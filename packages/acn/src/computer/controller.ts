import { randomBytes, randomUUID } from "node:crypto"
import { createServer } from "node:net"
import { FileSystem, Path } from "@effect/platform"
import { encodeWindowsCommand, mergeWindowsEnvironment, WindowsJobOwner, WindowsPipeName, WindowsPrivatePipes } from "@magnitudedev/utils/windows-native"
import { Data, Duration, Effect, Fiber, Option, Schedule, Schema, type Scope, Stream } from "effect"
import { loopbackCertificate } from "./certificate"
import { Node, Root, TEXT_LIMIT } from "./screen"

// One run of the controller and the only client it has. It listens on loopback alone, with a
// certificate and token made for this run, and is given only the scope to read windows.

export class ControllerFailed extends Data.TaggedError("ControllerFailed")<{
  readonly message: string
  /** The controller's own code for a request it refused; none when it could not be asked. */
  readonly code: Option.Option<string>
}> {}
const failed = (message: string, code = Option.none<string>()) => new ControllerFailed({ message, code })

const START_LIMIT = Duration.seconds(30)
/** A window is read within the controller's own 10 s deadline; answering may take a little longer. */
const REQUEST_LIMIT = Duration.seconds(15)

export interface WindowSnapshot {
  readonly nodes: ReadonlyArray<Node>
  /** Whether the window holds more than was read. */
  readonly incomplete: boolean
}

export interface Controller {
  readonly windows: Effect.Effect<ReadonlyArray<Root>, ControllerFailed>
  readonly read: (rootId: string) => Effect.Effect<WindowSnapshot, ControllerFailed>
}

const Refused = Schema.Struct({ ok: Schema.Literal(false), error: Schema.Struct({ code: Schema.String }) })
const answered = <A, I>(data: Schema.Schema<A, I>) => Schema.parseJson(Schema.Union(Schema.Struct({ ok: Schema.Literal(true), data }), Refused))
const Windows = answered(Schema.Struct({ roots: Schema.Array(Schema.Unknown) }))
const Snapshot = answered(Schema.Struct({
  export: Schema.Struct({ outline: Schema.Array(Schema.Unknown), truncation: Schema.Struct({ truncated: Schema.Boolean }) }),
}))
/** Those that can be understood: one odd window or element is left out, and takes no other with it. */
export const understood = <A, I>(schema: Schema.Schema<A, I>, items: ReadonlyArray<unknown>): ReadonlyArray<A> =>
  items.flatMap((item) => Option.toArray(Schema.decodeUnknownOption(schema)(item)))

interface Endpoint {
  readonly port: number
  readonly token: string
  readonly certificate: string
}

const request = (endpoint: Endpoint, path: string, body: Option.Option<unknown>, limit: Duration.DurationInput) => Effect.tryPromise({
  try: async (signal) => {
    // `tls` is Bun's: it trusts this run's certificate alone.
    const init: RequestInit & { readonly tls: { readonly ca: string } } = {
      method: Option.isSome(body) ? "POST" : "GET",
      headers: { authorization: `Bearer ${endpoint.token}`, "content-type": "application/json" },
      ...(Option.isSome(body) ? { body: JSON.stringify(body.value) } : {}),
      signal,
      redirect: "error",
      tls: { ca: endpoint.certificate },
    }
    const response = await fetch(`https://127.0.0.1:${endpoint.port}${path}`, init)
    return { status: response.status, text: await response.text() }
  },
  catch: () => failed("The computer controller did not answer."),
}).pipe(
  // The path alone: what was asked about, and answered, is the user's.
  Effect.tapError(() => Effect.logDebug("The computer controller did not answer").pipe(Effect.annotateLogs({ path: path.split("?")[0] }))),
  Effect.timeoutFail({ duration: limit, onTimeout: () => failed("The computer controller took too long to answer.") }))

const ask = <A, I>(endpoint: Endpoint, path: string, body: Option.Option<unknown>, schema: Schema.Schema<{ readonly ok: true; readonly data: A } | typeof Refused.Type, I>) =>
  request(endpoint, path, body, REQUEST_LIMIT).pipe(
    Effect.flatMap(({ text }) => Effect.mapError(Schema.decodeUnknown(schema)(text), () => failed("The computer controller sent an answer this version does not understand."))),
    Effect.flatMap((answer) => answer.ok ? Effect.succeed(answer.data) : Effect.fail(failed("The computer controller refused the request.", Option.some(answer.error.code)))),
  )

/** What the program is given of this service's environment: where Windows keeps things, and none of the service's own settings and keys. */
const inherited = [
  "SystemRoot", "windir", "SystemDrive", "ComSpec", "PATHEXT", "Path", "USERNAME", "USERDOMAIN", "USERPROFILE", "HOMEDRIVE", "HOMEPATH",
  "APPDATA", "LOCALAPPDATA", "ProgramData", "PUBLIC", "COMPUTERNAME", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS", "SESSIONNAME",
]
const baseEnvironment = () => Object.fromEntries(inherited.flatMap((name) => {
  const value = process.env[name]
  return value === undefined ? [] : [[name, value] as const]
}))

const freePort = Effect.async<number, ControllerFailed>((resume) => {
  const server = createServer()
  server.once("error", () => resume(Effect.fail(failed("No local port is free for the computer controller."))))
  server.listen({ host: "127.0.0.1", port: 0, exclusive: true }, () => {
    const address = server.address()
    server.close(() => resume(address !== null && typeof address === "object"
      ? Effect.succeed(address.port)
      : Effect.fail(failed("No local port is free for the computer controller."))))
  })
})

/** Starts the controller; it ends, with everything it started and wrote, when the scope closes. */
export const startController = (executable: string, root: string): Effect.Effect<
  Controller,
  ControllerFailed,
  Scope.Scope | FileSystem.FileSystem | Path.Path | WindowsJobOwner | WindowsPrivatePipes
> => Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const jobs = yield* WindowsJobOwner
  const pipes = yield* WindowsPrivatePipes
  const unavailable = () => failed("The computer controller could not be started.")
  // Holds the key, the token, the log and what the program unpacks into its temporary directory,
  // which it leaves behind when it is ended rather than exiting. What earlier runs could not clear is
  // cleared here if it can be; each run has a directory of its own, so what is still held stops nothing.
  const runs = path.join(root, "run")
  yield* fs.remove(runs, { recursive: true, force: true }).pipe(Effect.ignore)
  const run = path.join(runs, randomUUID())
  const clear = fs.remove(run, { recursive: true, force: true })
  yield* Effect.acquireRelease(
    fs.makeDirectory(path.join(run, "temp"), { recursive: true }).pipe(Effect.mapError(unavailable)),
    // Windows lets go of an ended program's files a moment after it ends.
    () => clear.pipe(Effect.retry(Schedule.recurs(20).pipe(Schedule.addDelay(() => "100 millis"))), Effect.ignore),
  )
  const { certificate, key } = loopbackCertificate(new Date())
  const endpoint: Endpoint = { port: yield* freePort, token: randomBytes(32).toString("base64url"), certificate }
  const files = { certificate: path.join(run, "certificate.pem"), key: path.join(run, "key.pem"), token: path.join(run, "token") }
  yield* Effect.all([
    fs.writeFileString(files.certificate, certificate),
    fs.writeFileString(files.key, key),
    fs.writeFileString(files.token, `${endpoint.token}\tcomputer.observe.semantic\n`),
  ]).pipe(Effect.mapError(unavailable))
  const outputName = WindowsPipeName.make(`\\\\.\\pipe\\magnitude-computer-${randomUUID()}`)
  const output = yield* pipes.bind(outputName, true).pipe(Effect.mapError(unavailable))
  // Its output is read so that it never blocks on it, and dropped.
  yield* output.accept.pipe(
    Effect.zipRight(Stream.repeatEffect(output.read).pipe(Stream.takeWhile((bytes) => bytes.length > 0), Stream.runDrain)),
    Effect.ignore,
    Effect.forkScoped,
  )
  const command = yield* encodeWindowsCommand({
    executable,
    arguments: [],
    environment: mergeWindowsEnvironment(baseEnvironment(), {
      COMPUTER_INTERACTION_HOST: "127.0.0.1",
      COMPUTER_INTERACTION_PORT: String(endpoint.port),
      COMPUTER_INTERACTION_LOG_LEVEL: "WARNING",
      NOCA_SERVICE_AUTH_TOKEN_FILE: files.token,
      NOCA_SERVICE_TLS_CERT_FILE: files.certificate,
      NOCA_SERVICE_TLS_KEY_FILE: files.key,
      NOCA_SERVICE_AUTH_PUBLIC_DOCS: "false",
      TEMP: path.join(run, "temp"),
      TMP: path.join(run, "temp"),
    }),
  }).pipe(Effect.mapError(unavailable))
  // An unsigned program can be refused by the computer's own policy, which is the user's to keep.
  const refused = () => failed("Windows did not let the computer controller run on this computer.")
  const job = yield* Effect.acquireRelease(
    jobs.spawn(command, { _tag: "Diagnostics", output: outputName, directory: run }).pipe(
      Effect.tapError((error) => Effect.logError("Could not start the computer controller", error)),
      Effect.mapError(refused),
    ),
    // In a fiber of its own, where its time limit works: this one cannot be interrupted, or already is.
    (owned) => owned.retire("10 seconds").pipe(
      Effect.interruptible,
      Effect.forkDaemon,
      Effect.flatMap(Fiber.join),
      Effect.catchAll((error) => Effect.logError("The computer controller’s end is unproven", error)),
    ),
  )
  yield* request(endpoint, "/health/live", Option.none(), "2 seconds").pipe(
    Effect.filterOrFail(({ status }) => status === 200, unavailable),
    Effect.retry(Schedule.spaced("200 millis")),
    Effect.raceFirst(Effect.zipRight(Effect.ignore(job.exit), Effect.fail(refused()))),
    Effect.timeoutFail({ duration: START_LIMIT, onTimeout: unavailable }),
  )
  return {
    windows: Effect.map(
      ask(endpoint, "/accessibility/windows?limit=500", Option.none(), Windows),
      ({ roots }) => understood(Root, roots),
    ),
    read: (rootId) => Effect.map(
      // Not retained: nothing here acts on what it reads, so the controller keeps none of it.
      ask(endpoint, "/accessibility/snapshot", Option.some({
        scope: { type: "root", root_id: rootId },
        view: "actionable",
        retain: false,
        max_nodes: 2_000,
        max_depth: 50,
        value_limit: TEXT_LIMIT,
        deadline_ms: 10_000,
      }), Snapshot),
      ({ export: { outline, truncation } }) => {
        const nodes = understood(Node, outline)
        return { nodes, incomplete: truncation.truncated || nodes.length < outline.length }
      },
    ),
  } satisfies Controller
})
