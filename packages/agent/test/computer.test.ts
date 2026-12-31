import { mkdtemp, readdir, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BunContext } from "@effect/platform-bun"
import { Deferred, Effect, Layer, Option, Ref, Schema, Stream } from "effect"
import { describe, expect, it } from "vitest"
import { MessageId, SessionId } from "@magnitudedev/acn-protocol/schemas/identifier"
import { ServingModelId } from "@magnitudedev/acn-protocol/schemas/serving-usage"
import type { AgentMode } from "@magnitudedev/acn-protocol/schemas/agent-event"
import * as Native from "@magnitudedev/icn-protocol/schemas"
import { GlobalStorage, makeGlobalStorage, SessionStoreLive } from "@magnitudedev/storage"
import { BunSqliteDriverLayer } from "@magnitudedev/storage/sqlite/bun"
import { AgentComputer, AgentInference, AgentSkills, InferenceObserver, SessionListObserver, Sessions, SessionsLive, type ToolResult } from "../src"

const chunk = (delta: Record<string, unknown>, finish?: string) => Schema.decodeUnknownSync(Native.ChatCompletionChunk)({
  id: "c", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta, ...(finish === undefined ? {} : { finish_reason: finish }) }],
  ...(finish === undefined ? {} : { timings: { cache_n: 0, prompt_n: 10, prompt_ms: 1, predicted_n: 5, predicted_ms: 1, sampler_ms: 0, parser_ms: 0, prompt_per_second: 1, prompt_per_token_ms: 1, predicted_per_second: 1, predicted_per_token_ms: 1, time_to_first_token_ms: 1 } }),
})
const says = (text: string) => [chunk({ content: text }), chunk({}, "stop")]
const calls = (name: string, input = "{}") => [chunk({ tool_calls: [{ index: 0, id: "x", type: "function", function: { name, arguments: input } }] }), chunk({}, "tool_calls")]
const models = Schema.decodeUnknownSync(Native.OpenAiModelsResponse)({ object: "list", data: ["m", "plain"].map((id) => ({
  id, object: "model", created: 0, owned_by: "local", name: id, description: "", context_length: 32768, supported_parameters: id === "m" ? ["tools"] : [],
  architecture: { input_modalities: ["text"], output_modalities: ["text"] }, top_provider: { context_length: 32768, is_moderated: false, max_completion_tokens: 4096 },
})) })
const settings = { temperature: Option.none(), maxOutputTokens: Option.none(), topP: Option.none(), topK: Option.none(), minP: Option.none(), repetitionPenalty: Option.none(), presencePenalty: Option.none(), frequencyPenalty: Option.none(), seed: Option.none(), stop: [] }
const session = SessionId.make("looks")

const harness = async (script: ReadonlyArray<ReadonlyArray<Native.ChatCompletionChunk> | Stream.Stream<Native.ChatCompletionChunk>>, look: (tool: string) => ToolResult, available = true) => {
  const root = await mkdtemp(join(tmpdir(), "magnitude-looks-"))
  const requests = Ref.unsafeMake<ReadonlyArray<Native.ChatCompletionRequest>>([])
  const allowed = new Set<string>()
  const seen = { sessions: 0, open: 0, runs: [] as string[] }
  const layer = SessionsLive.pipe(Layer.provide(Layer.mergeAll(
    SessionStoreLive.pipe(Layer.provide(Layer.mergeAll(Layer.succeed(GlobalStorage, makeGlobalStorage({ root })), BunSqliteDriverLayer, BunContext.layer))),
    Layer.succeed(AgentInference, {
      models: Effect.succeed(models),
      generate: (request) => Stream.unwrap(Effect.map(Ref.getAndUpdate(requests, (all) => [...all, request]), (before) => {
        const step = script[Math.min(before.length, script.length - 1)]!
        return Stream.StreamTypeId in step ? step : Stream.fromIterable(step)
      })),
    }),
    Layer.succeed(InferenceObserver, { hold: Effect.void, record: () => Effect.void }),
    Layer.succeed(SessionListObserver, { changed: Effect.void }),
    Layer.succeed(AgentSkills, { offered: Effect.succeed([]) }),
    Layer.succeed(AgentComputer, {
      available: Effect.succeed(available),
      allowed: (_, id) => Effect.sync(() => allowed.has(id)),
      spend: (_, id) => Effect.sync(() => { allowed.delete(id) }),
      session: Effect.acquireRelease(
        Effect.sync(() => { seen.sessions += 1; seen.open += 1; return { run: (tool: string) => Effect.sync(() => { seen.runs.push(tool); return look(tool) }) } }),
        () => Effect.sync(() => { seen.open -= 1 })),
    }),
    BunContext.layer,
  )))
  return { root, layer, requests, allowed, seen }
}

const send = (id: string, text: string, mode: AgentMode = "chat", model = "m") => Effect.flatMap(Sessions, (sessions) => sessions.send({
  sessionId: session, messageId: MessageId.make(id), text, uploads: [], savedBlobs: [], mentions: [],
  model: ServingModelId.make(model), mode, cwd: Option.none(), reasoningEffort: Option.none(), settings,
}))
/** Waits for the turn to be over, by the session's record. */
const settled = Effect.flatMap(Sessions, (sessions) => Effect.repeat(
  Effect.delay(sessions.list(0, 5), "20 millis"), { until: (page) => page.sessions[0]?.running === false && page.sessions[0]?.replyId !== undefined })).pipe(Effect.timeout("10 seconds"))
const names = (request: Native.ChatCompletionRequest) => Option.match(request.tools, { onNone: () => [], onSome: (tools) => tools.map((tool) => tool.function.name) })
const shown = (request: Native.ChatCompletionRequest) => JSON.stringify(request.messages)
const succeeded: ToolResult = { _tag: "succeeded", content: "SECRET-4471 on screen", summary: "Listed 2 windows" }

describe("looking at the computer", () => {
  it("tells the model where a look is turned on, in every mode, unless there is no such button or it can't look", async () => {
    const told = async (available: boolean, mode: AgentMode, model: string) => {
      const { layer, requests } = await harness([says("ok")], () => succeeded, available)
      await Effect.runPromise(Effect.zipRight(send("m1", "이 창 좀 봐 줘", mode, model), settled).pipe(Effect.provide(layer)))
      const [request] = Effect.runSync(Ref.get(requests))
      expect(names(request!)).not.toContain("list_windows")
      return shown(request!).includes("Look at my windows")
    }
    for (const mode of ["chat", "read_only", "full"] as const) {
      expect(await told(true, mode, "m"), mode).toBe(true)
      expect(await told(false, mode, "m"), mode).toBe(false)
    }
    expect(await told(true, "chat", "plain")).toBe(false)
  })
  it("is offered for the allowed message alone, and what it showed is never stored", async () => {
    const { layer, requests, allowed, seen, root } = await harness([calls("list_windows"), says("There are two."), says("Hello.")], () => succeeded)
    allowed.add("m1")
    await Effect.runPromise(Effect.gen(function* () {
      yield* send("m1", "무슨 창이 있어?")
      yield* settled
      yield* send("m2", "고마워")
      yield* Effect.repeat(Effect.delay(Ref.get(requests), "20 millis"), { until: (all) => all.length === 3 })
      yield* settled
      yield* Effect.sleep("50 millis")
      expect(seen).toEqual({ sessions: 1, open: 0, runs: ["list_windows"] })
    }).pipe(Effect.provide(layer)))
    const [first, second, third] = await Effect.runPromise(Ref.get(requests))
    expect(names(first!)).toEqual(["list_windows", "read_window"])
    expect(shown(second!)).toContain("SECRET-4471")
    expect(names(third!)).toEqual([])
    expect(shown(third!)).not.toContain("SECRET-4471")
    expect(shown(third!)).toContain("Listed 2 windows. What it showed is no longer available.")
    expect(allowed.size).toBe(0)
    for (const name of await readdir(root, { recursive: true, withFileTypes: true })) {
      if (name.isFile()) expect((await readFile(join(name.parentPath, name.name))).includes("SECRET-4471")).toBe(false)
    }
  })

  it("joins the agent's own tools in the other modes, and is absent without being allowed", async () => {
    const { layer, requests, allowed } = await harness([says("ok")], () => succeeded)
    allowed.add("m1")
    await Effect.runPromise(Effect.gen(function* () {
      yield* send("m1", "hi", "read_only")
      yield* settled
      yield* send("m2", "hi", "read_only")
      yield* Effect.repeat(Effect.delay(Ref.get(requests), "20 millis"), { until: (all) => all.length === 2 })
    }).pipe(Effect.provide(layer)))
    const [first, second] = await Effect.runPromise(Ref.get(requests))
    expect(names(first!)).toEqual(expect.arrayContaining(["read", "shell", "list_windows", "read_window"]))
    expect(names(second!)).toContain("read")
    expect(names(second!)).not.toContain("list_windows")
  })

  it("makes the model answer once it keeps failing, telling it why", async () => {
    const { layer, requests, allowed, seen } = await harness([calls("read_window"), calls("read_window"), calls("read_window"), says("I can't.")],
      () => ({ _tag: "failed", message: "Not allowed.", advice: "Answer without it." }))
    allowed.add("m1")
    await Effect.runPromise(Effect.zipRight(send("m1", "hi"), settled).pipe(Effect.provide(layer)))
    const all = await Effect.runPromise(Ref.get(requests))
    expect(seen.runs).toHaveLength(3)
    expect(all.map((request) => Option.getOrNull(request.tool_choice as Option.Option<unknown>))).toEqual(["auto", "auto", "auto", "none"])
    expect(shown(all[1]!)).toContain("Error: Not allowed. Answer without it.")
  })

  it("belongs to one message: neither the answer under way nor the next message's has it", async () => {
    // m1 may not look; m2, queued behind it, may; m3, queued behind that, may not.
    const gate = Effect.runSync(Deferred.make<void>())
    const { layer, requests, allowed, seen } = await harness([
      Stream.concat(Stream.fromIterable([chunk({ content: "wait" })]), Stream.unwrap(Effect.as(Deferred.await(gate), Stream.fromIterable(calls("list_windows"))))),
      calls("list_windows"), says("done"),
    ], () => succeeded)
    allowed.add("m2")
    await Effect.runPromise(Effect.gen(function* () {
      yield* send("m1", "hi")
      yield* Effect.repeat(Effect.delay(Ref.get(requests), "20 millis"), { until: (all) => all.length === 1 })
      yield* send("m2", "창 봐줘")
      expect(seen.sessions).toBe(0)
      yield* Deferred.succeed(gate, undefined)
      yield* settled
    }).pipe(Effect.provide(layer)))
    const [first, second, third] = await Effect.runPromise(Ref.get(requests))
    expect(names(first!)).toEqual([])
    // m1's own call was refused; m2's answer looked once.
    expect(seen.runs).toEqual(["list_windows"])
    expect(names(second!)).toContain("list_windows")
    expect(shown(third!)).toContain("SECRET-4471")
  })

  it("ends when a step takes another message, and what it showed goes with it", async () => {
    const gate = Effect.runSync(Deferred.make<void>())
    const { layer, requests, allowed, seen } = await harness([
      calls("list_windows"),
      Stream.concat(Stream.fromIterable([chunk({ content: "wait" })]), Stream.unwrap(Effect.as(Deferred.await(gate), Stream.fromIterable([chunk({}, "stop")])))),
      says("done"),
    ], () => succeeded)
    allowed.add("m1")
    await Effect.runPromise(Effect.gen(function* () {
      yield* send("m1", "창 봐줘")
      yield* Effect.repeat(Effect.delay(Ref.get(requests), "20 millis"), { until: (all) => all.length === 2 })
      yield* send("m2", "다른 얘기")
      yield* Deferred.succeed(gate, undefined)
      yield* Effect.repeat(Effect.delay(Ref.get(requests), "20 millis"), { until: (all) => all.length === 3 })
      yield* settled
    }).pipe(Effect.provide(layer)))
    const [, second, third] = await Effect.runPromise(Ref.get(requests))
    expect(shown(second!)).toContain("SECRET-4471")
    expect(names(third!)).toEqual([])
    expect(shown(third!)).not.toContain("SECRET-4471")
    expect(seen).toMatchObject({ sessions: 1, open: 0 })
  })

  it("ends with its session, even while someone still watches it", async () => {
    const { layer, allowed, seen, requests } = await harness([Stream.never], () => succeeded)
    allowed.add("m1")
    await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      const sessions = yield* Sessions
      yield* send("m1", "창 봐줘")
      yield* Effect.forkScoped(Stream.runDrain(sessions.watch(session)))
      yield* Effect.repeat(Effect.delay(Ref.get(requests), "20 millis"), { until: (all) => all.length === 1 })
      expect(seen.open).toBe(1)
      yield* sessions.remove(session)
      yield* Effect.repeat(Effect.delay(Effect.sync(() => seen.open), "20 millis"), { until: (open) => open === 0 }).pipe(Effect.timeout("3 seconds"))
    })).pipe(Effect.provide(layer)))
  })

  it("refuses a model that has no tools, keeping the message", async () => {
    const { layer, allowed, seen } = await harness([says("ok")], () => succeeded)
    allowed.add("m1")
    const refused = await Effect.runPromise(send("m1", "hi", "chat", "plain").pipe(Effect.flip, Effect.provide(layer)))
    expect(refused._tag === "InvalidSessionRequest" && refused.reason).toBe("model_without_tools")
    expect(allowed.size).toBe(1)
    expect(seen.sessions).toBe(0)
  })
})
