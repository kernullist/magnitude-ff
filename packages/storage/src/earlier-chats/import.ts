import { FileSystem, Path } from "@effect/platform"
import { Context, Effect, Layer, Option, Schema } from "effect"
import { MAX_TEXT_FILE_UPLOAD_BYTES } from "@magnitudedev/acn-protocol/schemas/attachments"
import { SessionId } from "@magnitudedev/acn-protocol/schemas/identifier"
import { GlobalStorage } from "../services/global-storage"
import { transaction, truncateWal } from "../sqlite/database"
import { type SqliteConnection, SqliteDriver } from "../sqlite/driver"
import { SessionStore } from "../session/store"
import { SessionStoreLive } from "../session/store-live"
import { convertChat } from "./convert"
import { attachmentId, EarlierChatEvent } from "./events"

// Brings the chats of `chats.sqlite`, where Magnitude kept them before 0.3.51, to a session each. The file stays as it
// is, so an earlier Magnitude still finds them; the only thing removed from it is a chat the user deletes here, since
// deleting must leave no copy behind.

/**
 * The chats already brought along, by ID: one deleted since is not brought back. `removing` are those deleted here
 * that the earlier file may still hold.
 */
const Imported = Schema.parseJson(Schema.Struct({
  version: Schema.Literal(1),
  chats: Schema.Array(Schema.String),
  removing: Schema.optionalWith(Schema.Array(Schema.String), { default: () => [] }),
}))

const SessionRows = Schema.Array(Schema.Struct({ session_id: SessionId, title: Schema.String }))
const EventRows = Schema.Array(Schema.Struct({ type: Schema.String, created_at: Schema.Number, data: Schema.String }))
const AttachmentRows = Schema.Array(Schema.Struct({ bytes: Schema.NullOr(Schema.Uint8ArrayFromSelf), extracted_text: Schema.NullOr(Schema.String) }))
const Tables = Schema.Array(Schema.Struct({ name: Schema.String }))
const Data = Schema.parseJson(Schema.Record({ key: Schema.String, value: Schema.Unknown }))

/** IDs become file names, and these come from a file. */
const isFileName = (id: string) => /^[A-Za-z0-9_-]{1,128}$/.test(id)

/** At most `limit` bytes of text, cut between characters. */
const textBytes = (text: string, limit: number) => {
  const bytes = new TextEncoder().encode(text)
  if (bytes.byteLength <= limit) return bytes
  return new TextEncoder().encode(new TextDecoder().decode(bytes.subarray(0, limit)).replace(/\uFFFD+$/, ""))
}

export interface EarlierChats {
  /** Brings along every earlier chat not yet brought, telling `progress` as they arrive, and returns how many there were. */
  readonly bring: (progress: Effect.Effect<void>) => Effect.Effect<number>
}
export const EarlierChats = Context.GenericTag<EarlierChats>("@magnitudedev/storage/EarlierChats")

/** How many chats arrive between two notices, so a long history shows as it comes. */
const NOTICE_EVERY = 20

export const makeEarlierChats = Effect.gen(function* () {
  const store = yield* SessionStore
  const storage = yield* GlobalStorage
  const driver = yield* SqliteDriver
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const source = path.join(storage.root, "chats.sqlite")
  const marker = path.join(storage.root, "chats-imported.json")

  const open = Effect.tap(driver.open(source, { create: false }), (db) => db.execute("PRAGMA busy_timeout=5000"))
  const tablesOf = (db: SqliteConnection) => db.query("SELECT name FROM sqlite_master WHERE type = 'table'").pipe(
    Effect.flatMap(Schema.decodeUnknown(Tables)), Effect.map((rows) => new Set(rows.map(({ name }) => name))))

  // Bringing a chat and deleting one take turns, so a chat is never brought after it was deleted.
  const turns = yield* Effect.makeSemaphore(1)
  // Read once, then kept here: every change goes through this service.
  const imported = yield* Effect.cached(fs.readFileString(marker).pipe(
    Effect.flatMap(Schema.decode(Imported)),
    Effect.map(({ chats, removing }) => ({ chats: new Set(chats), removing: new Set(removing) })),
    Effect.orElseSucceed(() => ({ chats: new Set<string>(), removing: new Set<string>() })),
  ))
  const remember = Effect.gen(function* () {
    const { chats, removing } = yield* imported
    const written = `${marker}.tmp`
    yield* fs.writeFileString(written, yield* Schema.encode(Imported)({ version: 1, chats: [...chats], removing: [...removing] }))
    yield* fs.rename(written, marker)
  })

  /** Removes chats from the earlier file, leaving nothing of them in its free pages either. */
  const purge = (ids: ReadonlyArray<string>) => Effect.scoped(Effect.gen(function* () {
    const { removing } = yield* imported
    const db = yield* open
    const tables = yield* tablesOf(db)
    yield* db.execute("PRAGMA secure_delete=ON")
    yield* transaction(db, Effect.forEach(
      ["chat_attachments", "events", "sessions"].filter((table) => tables.has(table)).flatMap((table) => ids.map((id) => [table, id] as const)),
      ([table, id]) => db.execute(`DELETE FROM ${table} WHERE session_id = ?`, [id]), { discard: true }))
    yield* truncateWal(db)
    for (const id of ids) removing.delete(id)
    yield* remember
  })).pipe(Effect.catchAllCause((cause) => Effect.logError("A deleted chat could not be removed from the earlier history yet", cause)))

  const bringOne = (db: SqliteConnection, hasAttachments: boolean, id: SessionId, title: string) => Effect.gen(function* () {
    if (Option.isSome(yield* store.record(id))) return
    const rows = yield* Effect.flatMap(
      db.query("SELECT type, created_at, data FROM events WHERE session_id = ? ORDER BY position", [id]), Schema.decodeUnknown(EventRows))
    const log = yield* Effect.forEach(rows, ({ type, created_at, data }) => Effect.flatMap(
      Schema.decode(Data)(data), (fields) => Schema.decodeUnknown(EarlierChatEvent)({ ...fields, type, time: created_at })))

    const directory = path.join(store.directory(id), "blobs")
    const sizes = new Map<string, number>()
    for (const event of log) {
      if (event._tag !== "message_sent" || !hasAttachments) continue
      for (const attachment of event.attachments) {
        const key = attachmentId(attachment)
        if (!isFileName(key)) continue
        const [row] = yield* Effect.flatMap(
          db.query("SELECT bytes, extracted_text FROM chat_attachments WHERE session_id = ? AND attachment_id = ?", [id, key]), Schema.decodeUnknown(AttachmentRows))
        const bytes = attachment._tag === "image" ? row?.bytes : row?.extracted_text === null || row === undefined ? undefined : textBytes(row.extracted_text, MAX_TEXT_FILE_UPLOAD_BYTES)
        if (bytes === undefined || bytes === null) continue
        yield* fs.makeDirectory(directory, { recursive: true })
        yield* fs.writeFile(path.join(directory, key), bytes)
        sizes.set(key, bytes.byteLength)
      }
    }
    yield* Option.match(convertChat(title, log, sizes), {
      onNone: () => Effect.void,
      onSome: ({ events, config }) => store.session(id).commit(events, config),
    })
  })

  const bring = (progress: Effect.Effect<void>) => Effect.scoped(Effect.gen(function* () {
    if (!(yield* fs.exists(source))) return 0
    const { chats: done, removing } = yield* imported
    if (removing.size > 0) yield* turns.withPermits(1)(purge([...removing]))
    const db = yield* open
    const tables = yield* tablesOf(db)
    if (!tables.has("sessions") || !tables.has("events")) return 0
    const chats = yield* Effect.flatMap(db.query("SELECT session_id, title FROM sessions ORDER BY updated_at DESC"), Schema.decodeUnknown(SessionRows))
    const waiting = chats.filter(({ session_id }) => !done.has(session_id) && isFileName(session_id))
    let brought = 0
    for (const { session_id, title } of waiting) {
      if (done.has(session_id)) continue
      // One chat that can't be read keeps none of the others; it is tried again at the next start.
      const outcome = yield* Effect.either(turns.withPermits(1)(Effect.suspend(() => done.has(session_id)
        ? Effect.void
        : Effect.tap(bringOne(db, tables.has("chat_attachments"), session_id, title), () => Effect.sync(() => done.add(session_id))))))
      if (outcome._tag === "Left") {
        yield* Effect.logWarning("An earlier chat could not be brought along").pipe(Effect.annotateLogs({ chat: session_id, cause: outcome.left._tag }))
        continue
      }
      brought += 1
      if (brought % NOTICE_EVERY === 0) yield* Effect.zipRight(turns.withPermits(1)(remember), progress)
    }
    if (brought > 0) yield* Effect.zipRight(turns.withPermits(1)(remember), progress)
    return brought
  })).pipe(Effect.catchAllCause((cause) => Effect.as(Effect.logError("Earlier chats could not be brought along", cause), 0)))

  // Written down before anything is deleted, so a crash between the two leaves neither a copy nor a chat that returns.
  const remove = (id: SessionId) => turns.withPermits(1)(Effect.gen(function* () {
    const earlier = yield* Effect.orElseSucceed(fs.exists(source), () => false)
    if (earlier) {
      const { chats, removing } = yield* imported
      chats.add(id)
      removing.add(id)
      yield* Effect.catchAll(remember, (cause) => Effect.logError("A deleted chat could not be noted", cause))
    }
    yield* store.delete(id)
    if (earlier) yield* purge([id])
  }))

  return {
    earlier: EarlierChats.of({ bring }),
    store: SessionStore.of({ ...store, delete: remove }),
  }
})

/** The session store, which also deletes a chat from the earlier history it came from, and what brings that history along. */
export const SessionStoreWithEarlierChatsLive = Layer.effectContext(Effect.map(makeEarlierChats, ({ earlier, store }) =>
  Context.make(SessionStore, store).pipe(Context.add(EarlierChats, earlier)))).pipe(Layer.provide(SessionStoreLive))
