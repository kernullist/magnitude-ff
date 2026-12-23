import { Deferred, Effect, Fiber, Option, Ref, Stream } from "effect"
import { describe, expect, it } from "vitest"
import { chatMessages, runningResponse } from "@magnitudedev/acn-protocol"
import type { ToolResult } from "../computer/view"
import { InferenceActivity } from "../inference-activity"
import { AcnServiceLifecycle } from "../service-lifecycle"
import { done, newChat, payload, serviceFixture, text, textOf, toolCall } from "./chat.test-support"
import { droppedResults } from "./request"
import { ChatService } from "./service"

const looked: ToolResult = { _tag: "succeeded", content: "SECRET meeting at 3", summary: "Read 1 element" }

/** Answers each request with the next scripted turn. */
const turns = (...scripts: ReadonlyArray<ReadonlyArray<ReturnType<typeof text>>>) => {
  let next = 0
  return () => Stream.fromIterable(scripts[Math.min(next++, scripts.length - 1)]!)
}
const ended = (chatId: ReturnType<typeof newChat>) => Effect.flatMap(ChatService, (chat) => chat.watch(chatId).pipe(
  Stream.runFoldWhile(
    { messages: [] as ReadonlyArray<any>, over: false },
    ({ over }) => !over,
    (state, update) => {
      const messages = [...state.messages]
      if (update._tag === "snapshot") messages.splice(0, messages.length, ...update.messages)
      if (update._tag === "changed") for (const { index, message } of update.messages) messages[index] = message
      return { messages, over: messages.length > 0 && Option.isNone(runningResponse(messages)) }
    },
  ),
  Effect.map(({ messages }) => messages.at(-1)),
))
void chatMessages

describe("tools in a chat", () => {
  it("looks, tells the model what it saw, and stores only that it looked", async () => {
    const calls: string[] = []
    const fixture = await Effect.runPromise(serviceFixture(
      turns([...toolCall("call", "read_window", '{"win', 'dow": 1}'), done("tool_calls")], [text("At 3."), done()], [text("Bye."), done()]),
      undefined,
      (tool, input) => Effect.sync(() => { calls.push(`${tool} ${input}`); return looked }),
    ))
    const chatId = newChat()
    const first = payload(chatId, "When is the meeting?")
    fixture.allowed.add(first.responseId)
    await fixture.run(Effect.gen(function* () {
      const chat = yield* ChatService
      yield* chat.start(first)
      const response = yield* ended(chatId)
      expect(response.end.value.outcome).toEqual({ _tag: "finished", finishReason: "stop" })
      expect(response.content.map((part: any) => part._tag)).toEqual(["tool", "text"])
      expect(response.content.map(textOf).join("")).toBe("At 3.")
      // Both turns count: 40 prompt tokens and 3 generated in each.
      expect(response.end.value.usage.value).toMatchObject({ promptTokens: 80, completionTokens: 6 })
      yield* chat.send(payload(chatId, "Thanks"))
      yield* ended(chatId)
    }))
    expect(calls).toEqual(['read_window {"window": 1}'])
    const [asked, answered, after] = fixture.requests
    expect(Option.getOrThrow(asked!.tools).map((tool) => tool.function.name)).toEqual(["list_windows", "read_window"])
    const second = JSON.stringify(answered!.messages)
    expect(second).toContain("SECRET meeting at 3")
    // The next response is told that it looked, not what it saw, and was not allowed to look itself.
    expect(JSON.stringify(after!.messages)).not.toContain("SECRET")
    expect(JSON.stringify(after!.messages)).toContain("Read 1 element. What it showed is no longer available.")
    expect(Option.isNone(after!.tools)).toBe(true)
    const stored = JSON.stringify(Option.getOrThrow(await Effect.runPromise(fixture.memory.events(chatId))))
    expect(stored).not.toContain("SECRET")
    expect(stored).toContain("Read 1 element")
  })

  it("offers no tools to a response that was not allowed them", async () => {
    const fixture = await Effect.runPromise(serviceFixture(turns([...toolCall("call", "list_windows", "{}"), done("tool_calls")])))
    const chatId = newChat()
    await fixture.run(Effect.gen(function* () {
      yield* (yield* ChatService).start(payload(chatId))
      const response = yield* ended(chatId)
      expect(response.content).toEqual([])
      expect(response.end.value.outcome.finishReason).toBe("tool_calls")
    }))
    expect(fixture.requests).toHaveLength(1)
    expect(Option.isNone(fixture.requests[0]!.tools)).toBe(true)
  })

  it("runs none of several calls made at once, and none of a turn cut short", async () => {
    let ran = 0
    const several = [...toolCall("a", "list_windows", "{}"), ...toolCall("b", "list_windows", "{}").map((piece) => ({
      ...piece, choices: piece.choices.map((choice) => ({ ...choice, delta: { ...choice.delta, tool_calls: Option.map(choice.delta.tool_calls, (all) => all.map((call) => ({ ...call, index: 1 }))) } })),
    }))]
    for (const [script, count] of [
      [[[...several, done("tool_calls")], [text("ok"), done()]], 2],
      [[[...toolCall("a", "read_window", '{"window": 1}'), done("length")]], 0],
    ] as const) {
      const fixture = await Effect.runPromise(serviceFixture(turns(...script), undefined, () => Effect.sync(() => { ran += 1; return looked })))
      const first = payload(newChat())
      fixture.allowed.add(first.responseId)
      await fixture.run(Effect.gen(function* () {
        yield* (yield* ChatService).start(first)
        const response = yield* ended(first.chatId)
        expect(response.content.filter((part: any) => part._tag === "tool")).toHaveLength(count)
      }))
    }
    expect(ran).toBe(0)
  })

  it("stops offering tools after three failures in a row, and after ten calls", async () => {
    for (const [result, calls] of [[{ _tag: "failed", message: "No.", advice: "" } as ToolResult, 3], [looked, 10]] as const) {
      const again = [...toolCall("same-id", "list_windows", "{}"), done("tool_calls")]
      const fixture = await Effect.runPromise(serviceFixture(
        (request) => Stream.fromIterable(JSON.stringify(request.tool_choice).includes("none") ? [text("Enough."), done()] : again),
        undefined,
        () => Effect.succeed(result),
      ))
      const first = payload(newChat())
      fixture.allowed.add(first.responseId)
      await fixture.run(Effect.gen(function* () {
        yield* (yield* ChatService).start(first)
        const response = yield* ended(first.chatId)
        const tools = response.content.filter((part: any) => part._tag === "tool")
        expect(tools).toHaveLength(calls)
        // The engine reused an ID; the chat's are its own.
        expect(new Set(tools.map((part: any) => part.callId)).size).toBe(calls)
        expect(response.content.at(-1).text).toBe("Enough.")
      }))
    }
  })

  it("lets the model correct itself after calling too much at once, within the response's own output limit", async () => {
    const three = [0, 1, 2].flatMap((index) => toolCall(`c${index}`, "list_windows", "{}").map((piece) => ({
      ...piece, choices: piece.choices.map((choice) => ({ ...choice, delta: { ...choice.delta, tool_calls: Option.map(choice.delta.tool_calls, (all) => all.map((call) => ({ ...call, index }))) } })),
    })))
    const fixture = await Effect.runPromise(serviceFixture(turns([...three, done("tool_calls")], [...toolCall("d", "list_windows", "{}"), done("tool_calls")], [text("Done."), done()]), undefined, () => Effect.succeed(looked)))
    const first = payload(newChat())
    fixture.allowed.add(first.responseId)
    await fixture.run(Effect.gen(function* () {
      yield* (yield* ChatService).start(first)
      const response = yield* ended(first.chatId)
      expect(response.content.filter((part: any) => part._tag === "tool").map((part: any) => part.outcome.value._tag)).toEqual(["failed", "failed", "failed", "succeeded"])
    }))
    // Each turn generated 3 of the 256 tokens the response may.
    expect(fixture.requests.map((request) => Option.getOrNull(request.max_tokens))).toEqual([256, 253, 250])
  })

  it("ends as it finished, without waiting for the controller to end or minding a stop meanwhile", async () => {
    let over = false
    const fixture = await Effect.runPromise(serviceFixture(
      turns([...toolCall("a", "list_windows", "{}"), done("tool_calls")], [text("Done."), done()]),
      undefined,
      () => Effect.succeed(looked),
      Effect.zipRight(Effect.sleep("400 millis"), Effect.sync(() => { over = true })),
    ))
    const first = payload(newChat())
    fixture.allowed.add(first.responseId)
    await fixture.run(Effect.gen(function* () {
      const chat = yield* ChatService
      yield* chat.start(first)
      const response = yield* ended(first.chatId)
      expect(over).toBe(false)
      yield* chat.stop({ chatId: first.chatId, responseId: first.responseId })
      expect(response.end.value.outcome).toEqual({ _tag: "finished", finishReason: "stop" })
      // The next response of the chat waits for the last one's controller.
      yield* chat.send(payload(first.chatId, "Next"))
      yield* ended(first.chatId)
      expect(over).toBe(true)
    }))
    // Spent once its response started.
    expect(fixture.allowed.size).toBe(0)
  })

  it("stops while a tool runs, and leaves the call without an outcome", async () => {
    const fixture = await Effect.runPromise(serviceFixture(turns([...toolCall("a", "list_windows", "{}"), done("tool_calls")]), undefined, () => Effect.never))
    const first = payload(newChat())
    fixture.allowed.add(first.responseId)
    await fixture.run(Effect.gen(function* () {
      const chat = yield* ChatService
      yield* chat.start(first)
      yield* chat.watch(first.chatId).pipe(Stream.takeUntil((update) => JSON.stringify(update).includes('"callId"')), Stream.runDrain)
      yield* chat.stop({ chatId: first.chatId, responseId: first.responseId })
      const response = yield* ended(first.chatId)
      expect(response.end.value.outcome).toEqual({ _tag: "stopped", by: "user" })
      expect(Option.isNone(response.content[0].outcome)).toBe(true)
    }))
  })

  it("ends at once when the service shuts down while a tool runs", async () => {
    const fixture = await Effect.runPromise(serviceFixture(turns([...toolCall("a", "list_windows", "{}"), done("tool_calls")]), undefined, () => Effect.never))
    const first = payload(newChat())
    fixture.allowed.add(first.responseId)
    await fixture.run(Effect.gen(function* () {
      const chat = yield* ChatService
      yield* chat.start(first)
      yield* chat.watch(first.chatId).pipe(Stream.takeUntil((update) => JSON.stringify(update).includes('"callId"')), Stream.runDrain)
      // Before the service drains, which it does only for some reasons and after telling its clients.
      yield* (yield* AcnServiceLifecycle).beginStopping({ reason: "icn-exited" })
      const response = yield* ended(first.chatId).pipe(Effect.timeout("3 seconds"))
      expect(response.end.value.outcome).toEqual({ _tag: "stopped", by: "shutdown" })
      expect(Option.isNone(response.content[0].outcome)).toBe(true)
    }))
    expect(fixture.requests).toHaveLength(1)
  })

  it("starts no look once the service shuts down, but lets an answer being written finish", async () => {
    for (const [rest, outcome] of [
      [[...toolCall("a", "list_windows", "{}"), done("tool_calls")], { _tag: "stopped", by: "shutdown" }],
      [[text(" there."), done()], { _tag: "finished", finishReason: "stop" }],
    ] as const) {
      let ran = 0
      const resume = await Effect.runPromise(Deferred.make<void>())
      const fixture = await Effect.runPromise(serviceFixture(
        () => Stream.concat(Stream.make(text("Hello")), Stream.unwrap(Effect.as(Deferred.await(resume), Stream.fromIterable(rest)))),
        undefined,
        () => Effect.sync(() => { ran += 1; return looked }),
      ))
      const first = payload(newChat())
      fixture.allowed.add(first.responseId)
      await fixture.run(Effect.gen(function* () {
        const chat = yield* ChatService
        yield* chat.start(first)
        yield* chat.watch(first.chatId).pipe(Stream.takeUntil((update) => JSON.stringify(update).includes("Hello")), Stream.runDrain)
        yield* (yield* AcnServiceLifecycle).beginStopping({ reason: "administrative" })
        const draining = yield* Effect.fork((yield* InferenceActivity).drain("3 seconds"))
        yield* Effect.sleep("50 millis")
        expect(Option.isNone(yield* Fiber.poll(draining))).toBe(true)
        yield* Deferred.succeed(resume, undefined)
        expect(yield* Fiber.join(draining)).toEqual({ drained: true, remaining: 0 })
        const response = yield* ended(first.chatId)
        expect(response.end.value.outcome).toEqual(outcome)
        expect(response.content.filter((part: any) => part._tag === "tool")).toEqual([])
      }))
      expect(ran).toBe(0)
      expect(fixture.requests).toHaveLength(1)
    }
  })

  it("starts no further turn when the service stops just as a look ends", async () => {
    const fixture = await Effect.runPromise(serviceFixture(turns([...toolCall("a", "list_windows", "{}"), done("tool_calls")], [text("Late."), done()]), undefined, () => Effect.succeed(looked)))
    const first = payload(newChat())
    fixture.allowed.add(first.responseId)
    await fixture.run(Effect.gen(function* () {
      const chat = yield* ChatService
      const lifecycle = yield* AcnServiceLifecycle
      // While the look's end is recorded: the look itself is over, and the next turn has not begun.
      yield* Ref.set(fixture.memory.failing, (commit) => {
        if (Option.exists(commit, (events) => events.some(({ _tag }) => _tag === "tool_ended"))) Effect.runSync(lifecycle.beginStopping({ reason: "administrative" }))
        return false
      })
      yield* chat.start(first)
      const response = yield* ended(first.chatId)
      expect(response.end.value.outcome).toEqual({ _tag: "stopped", by: "shutdown" })
      expect(response.content[0].outcome.value._tag).toBe("succeeded")
    }))
    expect(fixture.requests).toHaveLength(1)
  })
})

describe("results kept in a running response", () => {
  it("drops the oldest in batches, never all", () => {
    expect([0, 6, 7, 9, 10].map(droppedResults)).toEqual([0, 0, 3, 3, 6])
  })
})
