import { createHash } from "node:crypto"
import { deflateRawSync } from "node:zlib"
import { FileSystem, Path } from "@effect/platform"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Effect, Layer } from "effect"
import { describe, expect, it } from "vitest"
import { CONTROLLER_EXECUTABLE, controllerInstallation, controllerPackage, unzip } from "./package"

/** A ZIP archive of these files, each deflated or stored. */
const zip = (files: ReadonlyArray<readonly [name: string, content: string, deflated: boolean]>) => {
  const bodies: Buffer[] = []
  const directory: Buffer[] = []
  let at = 0
  for (const [name, content, deflated] of files) {
    const data = deflated ? deflateRawSync(Buffer.from(content)) : Buffer.from(content)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(name.length, 26)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(deflated ? 8 : 0, 10)
    entry.writeUInt32LE(data.length, 20)
    entry.writeUInt32LE(content.length, 24)
    entry.writeUInt16LE(name.length, 28)
    entry.writeUInt32LE(at, 42)
    bodies.push(local, Buffer.from(name), data)
    directory.push(entry, Buffer.from(name))
    at += 30 + name.length + data.length
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(at, 16)
  return Buffer.concat([...bodies, ...directory, end])
}

describe("unzip", () => {
  it("unpacks only what is wanted", () => {
    const files = unzip(zip([["a.exe", "program ".repeat(50), true], ["terminal.exe", "never", true], ["NOTICE", "notice", false]]), ["a.exe", "NOTICE", "absent"])
    expect([...files].map(([name, data]) => [name, data.toString()])).toEqual([["a.exe", "program ".repeat(50)], ["NOTICE", "notice"]])
  })
  it("refuses what is not an archive", () => {
    expect(() => unzip(Buffer.from("<html>"), ["a"])).toThrow()
  })
})

describe("the installed program", () => {
  const using = <A>(content: string, use: (made: { readonly verify: Effect.Effect<string, { readonly message: string }>; readonly file: string; readonly fs: FileSystem.FileSystem }) => Effect.Effect<A, unknown>) =>
    Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped()
      const file = path.join(root, `noca-${controllerPackage.version}`, CONTROLLER_EXECUTABLE)
      yield* fs.makeDirectory(path.dirname(file), { recursive: true })
      yield* fs.writeFileString(file, content)
      const { verified } = yield* controllerInstallation(root, { executable: createHash("sha256").update("genuine").digest("hex") })
      return yield* use({ verify: verified, file, fs })
    })).pipe(Effect.provide(Layer.merge(BunFileSystem.layer, BunPath.layer))))

  it("runs when it is the expected one", () => using("genuine", ({ verify, file }) => Effect.map(verify, (path) => expect(path).toBe(file))))
  it("is removed, and not run, when it was changed", () => using("changed", ({ verify, file, fs }) => Effect.gen(function* () {
    expect((yield* Effect.flip(verify)).message).toContain("was changed")
    expect(yield* fs.exists(file)).toBe(false)
  })))
  it("stays when it only cannot be read", () => using("genuine", ({ verify, file, fs }) => Effect.gen(function* () {
    // A directory in its place is as unreadable as a file someone holds.
    yield* fs.remove(file)
    yield* fs.makeDirectory(file)
    expect((yield* Effect.flip(verify)).message).toContain("could not be read")
    expect(yield* fs.exists(file)).toBe(true)
  })))
})
