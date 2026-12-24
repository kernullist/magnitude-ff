import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BunContext } from "@effect/platform-bun"
import { Effect, Fiber, Layer, Option, Ref, Schema, Stream } from "effect"
import { Database } from "bun:sqlite"
import { describe, expect, it } from "vitest"
import { SessionId } from "@magnitudedev/acn-protocol/schemas/identifier"
import type { SessionView } from "@magnitudedev/acn-protocol/schemas/transcript"
import * as Native from "@magnitudedev/icn-protocol/schemas"
import { EarlierChats, GlobalStorage, makeGlobalStorage, SessionStoreWithEarlierChatsLive } from "@magnitudedev/storage"
import { BunSqliteDriverLayer } from "@magnitudedev/storage/sqlite/bun"
import { AgentInference, AgentSkills, InferenceObserver, SessionListObserver, Sessions, SessionsLive } from "../src"

const settings = { systemPrompt: "You are helpful.", temperature: 0.5, stop: [] }
const t0 = 1_760_000_000_000
type Row = readonly [type: string, version: number, at: number, data: object]

const asked = (id: string, at: number, text: string, extra: object = {}): Row => ["message_sent", 2, t0 + at, { messageId: id, text, attachments: [], ...extra }]
const began = (id: string, at: number, extra: object = {}): Row => ["response_started", 2, t0 + at, { responseId: id, model: "test-model", settings, computer: false, ...extra }]
const wrote = (id: string, at: number, part: string, ...deltas: string[]): Row => ["response_output", 1, t0 + at, { responseId: id, part, deltas, at: deltas.map((_, index) => index * 10) }]
const finished = (id: string, at: number, outcome: object = { type: "finished", finishReason: "stop" }): Row => ["response_ended", 1, t0 + at, {
  responseId: id, outcome,
  usage: { promptTokens: 100, cachedTokens: 40, completionTokens: 20 },
  timings: { promptMs: 10, predictedMs: 200, samplerMs: 1, parserMs: 1, timeToFirstTokenMs: 12 },
}]

const history = async (version: 1 | 3, chats: Readonly<Record<string, { title: string; rows: ReadonlyArray<Row> }>>, attachments: ReadonlyArray<readonly [chat: string, id: string, media: string, bytes: Uint8Array | null, text: string | null]> = []) => {
  const root = await mkdtemp(join(tmpdir(), "magnitude-earlier-chats-"))
  const db = new Database(join(root, "chats.sqlite"), { create: true })
  db.run("PRAGMA journal_mode=WAL")
  db.run("CREATE TABLE events (position INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, type TEXT NOT NULL, version INTEGER NOT NULL, created_at INTEGER NOT NULL, data TEXT NOT NULL)")
  db.run("CREATE TABLE sessions (session_id TEXT PRIMARY KEY, title TEXT NOT NULL, message_count INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)")
  if (version === 3) db.run("CREATE TABLE chat_attachments (session_id TEXT NOT NULL, attachment_id TEXT NOT NULL, media_type TEXT NOT NULL, bytes BLOB, extracted_text TEXT, PRIMARY KEY (session_id, attachment_id))")
  db.run(`PRAGMA user_version=${version}`)
  for (const [id, { title, rows }] of Object.entries(chats)) {
    db.run("INSERT INTO sessions VALUES (?, ?, ?, ?, ?)", [id, title, 1, rows[0]?.[2] ?? t0, rows.at(-1)?.[2] ?? t0])
    for (const [type, eventVersion, at, data] of rows) db.run("INSERT INTO events (session_id, type, version, created_at, data) VALUES (?, ?, ?, ?, ?)", [id, type, eventVersion, at, JSON.stringify(data)])
  }
  for (const [chat, id, media, bytes, text] of attachments) db.run("INSERT INTO chat_attachments VALUES (?, ?, ?, ?, ?)", [chat, id, media, bytes, text])
  db.close()
  return root
}

const models = Schema.decodeUnknownSync(Native.OpenAiModelsResponse)({ object: "list", data: [{
  id: "test-model", object: "model", created: 0, owned_by: "local", name: "test-model", description: "", context_length: 32768, supported_parameters: ["tools"],
  architecture: { input_modalities: ["text"], output_modalities: ["text"] }, top_provider: { context_length: 32768, is_moderated: false, max_completion_tokens: 4096 },
}] })

/** Runs against a data folder as the service would, counting the model calls made. */
const inFolder = <A, E>(root: string, effect: Effect.Effect<A, E, Sessions | EarlierChats>) => Effect.runPromise(Effect.gen(function* () {
  const calls = yield* Ref.make(0)
  const store = SessionStoreWithEarlierChatsLive.pipe(Layer.provideMerge(Layer.mergeAll(Layer.succeed(GlobalStorage, makeGlobalStorage({ root })), BunSqliteDriverLayer, BunContext.layer)))
  const layer = SessionsLive.pipe(Layer.provideMerge(store), Layer.provide(Layer.mergeAll(
    Layer.succeed(AgentInference, { models: Effect.succeed(models), generate: () => Stream.unwrap(Effect.as(Ref.update(calls, (n) => n + 1), Stream.never)) }),
    Layer.succeed(InferenceObserver, { hold: Effect.void, record: () => Effect.void }),
    Layer.succeed(SessionListObserver, { changed: Effect.void }),
    Layer.succeed(AgentSkills, { offered: Effect.succeed([]) }),
    BunContext.layer,
  )))
  const result = yield* effect.pipe(Effect.provide(layer))
  return { result, calls: yield* Ref.get(calls) }
}))

const bring = Effect.flatMap(EarlierChats, (earlier) => earlier.bring(Effect.void))
const view = (id: string) => Effect.flatMap(Sessions, (sessions) => sessions.watch(SessionId.make(id)).pipe(
  Stream.filterMap((event) => event._tag === "state" ? Option.some(event.view) : Option.none()), Stream.runHead, Effect.map(Option.getOrThrow)))
const list = Effect.flatMap(Sessions, (sessions) => sessions.list(0, 50))

/** The transcript as the reader sees it. */
const read = ({ transcript }: SessionView) => transcript.entries.flatMap((entry) => {
  switch (entry._tag) {
    case "user": return [`user: ${entry.parts.map((part) => part._tag === "text" ? part.text : part._tag === "file" ? `<${Option.getOrNull(part.file.name)} ${part.file.mediaType} ${part.file.bytes}>` : "?").join(" ")}`]
    case "step": return [
      ...entry.parts.map((part) => `${part._tag}: ${part.text}`),
      ...entry.toolCalls.map((call) => `${call.name}(${call.input}) ${Option.match(call.end, { onNone: () => "running", onSome: ({ outcome }) => outcome._tag })}`),
      `end: ${Option.match(entry.end, { onNone: () => "running", onSome: ({ outcome }) => outcome._tag })}`,
    ]
    case "notice": return [`notice: ${entry.kind}`]
    default: return [entry._tag]
  }
})

describe("chats kept before the agent", () => {
  it("become conversations with the same words, times, title and measurements, without asking the model anything", async () => {
    const root = await history(3, {
      talk: { title: "내가 지은 제목", rows: [
        asked("m1", 0, "안녕"), began("r1", 1), wrote("r1", 100, "reasoning", "생각", "중"), wrote("r1", 200, "text", "반갑"), wrote("r1", 300, "text", "습니다", "."), finished("r1", 400),
        asked("m2", 500, "하나 더"), began("r2", 501), wrote("r2", 600, "text", "틀린 답"), finished("r2", 700),
        began("r3", 800, { replaces: "r2", reasoningEffort: "high" }), wrote("r3", 900, "text", "맞는 답"), finished("r3", 1000),
      ] },
    })
    const { result: [brought, page, opened], calls } = await inFolder(root, Effect.gen(function* () {
      return [yield* bring, yield* list, yield* view("talk")] as const
    }))
    expect(brought).toBe(1)
    expect(page.sessions).toMatchObject([{ id: "talk", title: "내가 지은 제목", messageCount: 2, running: false, time: { created: t0, updated: t0 + 1000 } }])
    expect(read(opened)).toEqual(["user: 안녕", "reasoning: 생각중", "text: 반갑습니다.", "end: completed", "user: 하나 더", "text: 맞는 답", "end: completed"])
    expect(opened.config).toEqual({ model: Option.some("test-model"), reasoningEffort: Option.some("high"), mode: "chat", cwd: Option.none() })
    const step = opened.transcript.entries.find((entry) => entry._tag === "step")
    expect(step?._tag === "step" && Option.getOrThrow(Option.getOrThrow(step.end).usage)).toMatchObject({ inputTokens: 100, outputTokens: 20, cachedTokens: Option.some(40) })
    expect(calls).toBe(0)
  })

  it("keep how a response went wrong, was stopped, or was cut off, and leave none of them running", async () => {
    const root = await history(1, {
      ends: { title: "실패", rows: [
        ["message_sent", 1, t0, { messageId: "m1", text: "실패" }], ["response_started", 1, t0 + 1, { responseId: "r1", model: "test-model", settings }],
        ["response_ended", 1, t0 + 2, { responseId: "r1", outcome: { type: "failed", error: { type: "inference", code: "context_length_exceeded", message: "Too long." } } }],
        ["message_sent", 1, t0 + 3, { messageId: "m2", text: "멈춤" }], ["response_started", 1, t0 + 4, { responseId: "r2", model: "test-model", settings }],
        wrote("r2", 5, "text", "여기까"), ["response_ended", 1, t0 + 6, { responseId: "r2", outcome: { type: "stopped", by: "user" } }],
        ["message_sent", 1, t0 + 7, { messageId: "m3", text: "꺼짐" }], ["response_started", 1, t0 + 8, { responseId: "r3", model: "test-model", settings }], wrote("r3", 9, "text", "쓰다"),
      ] },
    })
    const { result: opened, calls } = await inFolder(root, Effect.zipRight(bring, view("ends")))
    expect(read(opened).filter((line) => !line.startsWith("notice"))).toEqual(["user: 실패", "end: failed", "user: 멈춤", "text: 여기까", "end: interrupted", "user: 꺼짐", "text: 쓰다", "end: interrupted"])
    expect(opened.session).toMatchObject({ title: "실패", running: false })
    expect(Option.isNone(opened.activeTurnId)).toBe(true)
    expect(calls).toBe(0)
  })

  it("keep attachments, and the calls that looked at windows", async () => {
    const png = new Uint8Array([137, 80, 78, 71])
    const root = await history(3, {
      files: { title: "파일", rows: [
        asked("m1", 0, "요약해줘", { attachments: [
          { type: "image", image: { id: "img1", name: "a.png", mediaType: "image/png", bytes: 4, width: 2, height: 3 } },
          { type: "file", id: "pdf1", name: "보고서.pdf", mediaType: "application/pdf", bytes: 999, pageCount: 2, truncated: false },
        ] }),
        began("r1", 1, { computer: true }), wrote("r1", 2, "text", "볼게요."),
        ["tool_requested", 1, t0 + 3, { responseId: "r1", callId: "0-a", tool: "list_windows", arguments: "{}" }],
        ["tool_ended", 1, t0 + 4, { responseId: "r1", callId: "0-a", outcome: { type: "succeeded", summary: "Listed 3 windows" } }],
        ["tool_requested", 1, t0 + 5, { responseId: "r1", callId: "1-a", tool: "read_window", arguments: "{\"window\":1}" }],
        ["tool_ended", 1, t0 + 6, { responseId: "r1", callId: "1-a", outcome: { type: "failed", message: "Closed." } }],
        wrote("r1", 7, "text", "끝."), finished("r1", 8),
      ] },
    }, [["files", "img1", "image/png", png, null], ["files", "pdf1", "application/pdf", null, "매출 4471"]])
    const { result: [opened, image, text] } = await inFolder(root, Effect.gen(function* () {
      yield* bring
      const sessions = yield* Sessions
      const id = SessionId.make("files")
      return [yield* view("files"), yield* sessions.readBlob(id, "img1" as never), yield* sessions.readBlob(id, "pdf1" as never)] as const
    }))
    expect(read(opened)).toEqual([
      "user: 요약해줘 <a.png image/png 4> <보고서.pdf.txt text/plain 11>",
      "text: 볼게요.", "list_windows({}) completed", "read_window({\"window\":1}) failed", "end: completed", "text: 끝.", "end: completed",
    ])
    expect(Buffer.from(image.data, "base64")).toEqual(Buffer.from(png))
    expect(Buffer.from(text.data, "base64").toString()).toBe("매출 4471")
  })

  it("arrive once: a deleted one stays deleted, here and in the earlier file, and a new one there still comes", async () => {
    const rows = (id: string): ReadonlyArray<Row> => [asked(`m-${id}`, 0, `secret-${id}`), began(`r-${id}`, 1), wrote(`r-${id}`, 2, "text", "ok"), finished(`r-${id}`, 3)]
    const root = await history(3, { one: { title: "one", rows: rows("one") }, two: { title: "two", rows: rows("two") } })
    await inFolder(root, Effect.gen(function* () {
      expect(yield* bring).toBe(2)
      expect(yield* bring).toBe(0)
      yield* Effect.flatMap(Sessions, (sessions) => sessions.remove(SessionId.make("one")))
    }))
    const held = Buffer.concat(["chats.sqlite", "chats.sqlite-wal"].map((name) => join(root, name)).filter(existsSync).map((file) => readFileSync(file)))
    expect(held.includes("secret-one")).toBe(false)
    expect(held.includes("secret-two")).toBe(true)

    const db = new Database(join(root, "chats.sqlite"))
    db.run("INSERT INTO sessions VALUES ('three', 'three', 1, 1, 1)")
    for (const [type, version, at, data] of rows("three")) db.run("INSERT INTO events (session_id, type, version, created_at, data) VALUES ('three', ?, ?, ?, ?)", [type, version, at, JSON.stringify(data)])
    db.close()
    const { result } = await inFolder(root, Effect.gen(function* () {
      expect(yield* bring).toBe(1)
      return (yield* list).sessions.map((session) => session.id).sort()
    }))
    expect(result).toEqual(["three", "two"])
  })

  it("stay deleted when deleted while others still arrive, or when the earlier file was busy", async () => {
    const rows = (id: string): ReadonlyArray<Row> => [asked(`m-${id}`, 0, `secret-${id}`), began(`r-${id}`, 1), wrote(`r-${id}`, 2, "text", "ok"), finished(`r-${id}`, 3)]
    const ids = Array.from({ length: 30 }, (_, index) => `chat${index}`)
    const root = await history(3, Object.fromEntries(ids.map((id) => [id, { title: id, rows: rows(id) }])))
    const left = () => { const db = new Database(join(root, "chats.sqlite")); const all = db.query("SELECT session_id AS id FROM sessions").all() as { id: string }[]; db.close(); return all.map(({ id }) => id) }
    const { result } = await inFolder(root, Effect.gen(function* () {
      const sessions = yield* Sessions
      const arriving = yield* Effect.fork(bring)
      const first = yield* Effect.repeat(Effect.delay(list, "5 millis"), { until: (page) => page.sessions.length > 0 })
      const gone = first.sessions[0]!.id
      yield* sessions.remove(gone)
      yield* Fiber.join(arriving)
      expect(left()).not.toContain(gone)
      expect((yield* list).sessions).toHaveLength(29)
      return gone
    }))
    writeFileSync(join(root, "chats-imported.json"), JSON.stringify({ version: 1, chats: ids, removing: ["chat7"] }))
    const again = await inFolder(root, Effect.gen(function* () {
      expect(yield* bring).toBe(0)
      return (yield* list).sessions.map((entry) => entry.id as string)
    }))
    expect(again.result).not.toContain(result)
    expect(left()).not.toContain("chat7")
    expect(JSON.parse(readFileSync(join(root, "chats-imported.json"), "utf8")).removing).toEqual([])
  })

  it("come without the ones that can't be read, and from no file at all", async () => {
    const root = await history(3, {
      bad: { title: "bad", rows: [["message_sent", 9, t0, { nonsense: true }]] },
      "../escape": { title: "escape", rows: [asked("m", 0, "x"), began("r", 1), finished("r", 2)] },
      good: { title: "good", rows: [asked("m", 0, "hi"), began("r", 1), finished("r", 2)] },
    })
    const { result } = await inFolder(root, Effect.gen(function* () {
      expect(yield* bring).toBe(1)
      return (yield* list).sessions.map((session) => session.id)
    }))
    expect(result).toEqual(["good"])
    expect(existsSync(join(root, "escape"))).toBe(false)

    const empty = await mkdtemp(join(tmpdir(), "magnitude-earlier-chats-"))
    expect((await inFolder(empty, bring)).result).toBe(0)
    await writeFile(join(empty, "chats.sqlite"), "not a database at all, only some text that is long enough to be read as one")
    expect((await inFolder(empty, bring)).result).toBe(0)
  })
})
