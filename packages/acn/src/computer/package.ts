import { createHash } from "node:crypto"
import { inflateRawSync } from "node:zlib"
import { FileSystem, type HttpClient, Path } from "@effect/platform"
import { Data, Effect, Option } from "effect"
import type { ComputerViewPackage } from "@magnitudedev/acn-protocol"
import { defaultArtifactDownloadPolicy, downloadArtifact } from "@magnitudedev/release"

// NVIDIA's NOCA computer controller, downloaded from NVIDIA's own release and never shipped with
// Magnitude. Its version and digests are pinned here, so only an update of Magnitude changes it.
// The archive also holds browser and terminal controllers, which are never unpacked.

export const CONTROLLER_EXECUTABLE = "computer_controller.exe"
/** The digest of the executable inside the pinned archive, checked again before every run. */
const EXECUTABLE_SHA256 = "c736ddd05407199a3a0a97e7974d29fc73af80db27dc869491b7b3bf600bd740"
const ARCHIVE_SHA256 = "a28ea8b74302e3c8bb3e8ecfc5b8b4ce4b81b47ebcf7926bd1fc136e9c2e03ac"
const NOTICES = ["LICENSE", "NOTICE", "THIRD-PARTY.txt", "THIRD_PARTY_NOTICES.md"]

export const controllerPackage: ComputerViewPackage = {
  name: "NOCA computer controller",
  version: "0.0.1",
  publisher: "NVIDIA",
  source: "https://github.com/NVIDIA/NOCA/releases/download/v0.0.1/noca-controllers-windows-v0.0.1.zip",
  bytes: 82_456_926,
}

export class ControllerPackageFailed extends Data.TaggedError("ControllerPackageFailed")<{ readonly message: string }> {}
const failed = (message: string) => new ControllerPackageFailed({ message })

/** The named files of a ZIP archive whose digest is already verified. */
export const unzip = (archive: Buffer, wanted: ReadonlyArray<string>): ReadonlyMap<string, Buffer> => {
  const end = archive.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  if (end < 0) throw new Error("not a ZIP archive")
  const files = new Map<string, Buffer>()
  let at = archive.readUInt32LE(end + 16)
  for (let left = archive.readUInt16LE(end + 10); left > 0; left -= 1) {
    if (archive.readUInt32LE(at) !== 0x02014b50) throw new Error("damaged ZIP directory")
    const method = archive.readUInt16LE(at + 10)
    const packed = archive.readUInt32LE(at + 20)
    const size = archive.readUInt32LE(at + 24)
    const nameLength = archive.readUInt16LE(at + 28)
    const name = archive.toString("utf8", at + 46, at + 46 + nameLength)
    const header = archive.readUInt32LE(at + 42)
    at += 46 + nameLength + archive.readUInt16LE(at + 30) + archive.readUInt16LE(at + 32)
    if (!wanted.includes(name)) continue
    const start = header + 30 + archive.readUInt16LE(header + 26) + archive.readUInt16LE(header + 28)
    const data = archive.subarray(start, start + packed)
    if (method !== 0 && method !== 8) throw new Error("unsupported ZIP compression")
    const content = method === 0 ? Buffer.from(data) : inflateRawSync(data, { maxOutputLength: size })
    if (content.length !== size) throw new Error("damaged ZIP entry")
    files.set(name, content)
  }
  return files
}

const sha256 = (content: Uint8Array) => createHash("sha256").update(content).digest("hex")

export interface ControllerInstallation {
  readonly installed: Effect.Effect<boolean>
  /** The executable, once its content is checked against the pinned digest. */
  readonly verified: Effect.Effect<string, ControllerPackageFailed>
  readonly install: (progress: (completedBytes: number) => Effect.Effect<void>) => Effect.Effect<void, ControllerPackageFailed, HttpClient.HttpClient>
}

/** The controller's installation in this directory. */
export const controllerInstallation = (root: string, expected = { executable: EXECUTABLE_SHA256 }) => Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = path.join(root, `noca-${controllerPackage.version}`)
  const executable = path.join(directory, CONTROLLER_EXECUTABLE)
  return {
    installed: fs.exists(executable).pipe(Effect.orElseSucceed(() => false)),
    verified: fs.readFile(executable).pipe(
      // It may only be held for a moment, by a virus scan perhaps, so it stays.
      Effect.mapError(() => failed("The computer controller’s file could not be read. Try again in a moment.")),
      Effect.flatMap((content) => sha256(content) === expected.executable
        ? Effect.succeed(executable)
        // A changed file is removed, so it can be installed again.
        : Effect.zipRight(
          fs.remove(directory, { recursive: true }).pipe(Effect.ignore),
          Effect.fail(failed("The computer controller’s file was changed, so it was removed and not run. Download it again to use it.")),
        )),
    ),
    install: (progress) => Effect.gen(function* () {
      const downloads = path.join(root, "download")
      const archive = path.join(downloads, "controllers.zip")
      const staging = path.join(root, "staging")
      yield* fs.remove(archive, { force: true })
      yield* downloadArtifact({
        url: controllerPackage.source,
        destination: archive,
        bytes: controllerPackage.bytes,
        sha256: ARCHIVE_SHA256,
        strategy: { _tag: "Sequential" },
        policy: { ...defaultArtifactDownloadPolicy, retryWindow: "1 minute" },
        onProgress: Option.some(({ acceptedBytes }) => progress(acceptedBytes)),
        onVerificationProgress: Option.none(),
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.tapError((error) => Effect.logError("Could not download the computer controller", error)),
        Effect.mapError(() => failed("The download failed. Check your internet connection and try again.")),
      )
      const content = yield* fs.readFile(archive)
      const unpacked = yield* Effect.try({
        try: () => unzip(Buffer.from(content.buffer, content.byteOffset, content.byteLength), [CONTROLLER_EXECUTABLE, ...NOTICES]),
        catch: () => failed("The downloaded file could not be unpacked."),
      })
      const program = unpacked.get(CONTROLLER_EXECUTABLE)
      if (program === undefined || sha256(program) !== expected.executable) {
        return yield* failed("The downloaded file does not hold the expected program.")
      }
      // Written aside and moved into place, so an installation that exists is a whole one.
      yield* fs.remove(staging, { recursive: true, force: true })
      yield* fs.makeDirectory(staging, { recursive: true })
      yield* Effect.forEach(unpacked, ([name, data]) => fs.writeFile(path.join(staging, name), data), { discard: true })
      yield* fs.remove(directory, { recursive: true, force: true })
      yield* fs.rename(staging, directory)
      yield* fs.remove(downloads, { recursive: true, force: true })
    }).pipe(Effect.catchTags({
      BadArgument: () => failed("The computer controller could not be saved."),
      SystemError: () => failed("The computer controller could not be saved. Check that the disk has room."),
    })),
  } satisfies ControllerInstallation
})
