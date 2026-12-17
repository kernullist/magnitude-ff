import { Effect, Either } from "effect"
import { describe, expect, it } from "vitest"
import { harnessCommand } from "./executable"

describe("harnessCommand", () => {
  const run = (executable: string, args: ReadonlyArray<string>, platform: NodeJS.Platform) =>
    Effect.runSync(Effect.either(harnessCommand(executable, args, platform)))

  it("spawns native executables directly", () => {
    const command = Either.getOrThrow(run("C:\\Tools\\codex.exe", ["debug", "models"], "win32"))
    expect(command).toMatchObject({ command: "C:\\Tools\\codex.exe", args: ["debug", "models"], shell: false })
    expect(Either.getOrThrow(run("/usr/local/bin/codex.cmd", ["--version"], "darwin"))).toMatchObject({ shell: false })
  })

  it("runs Windows batch shims through cmd.exe as one quoted command line", () => {
    const command = Either.getOrThrow(run("C:\\Users\\Q A\\AppData\\Roaming\\npm\\codex.CMD", ["debug", "models", "--bundled", "C:\\a b"], "win32"))
    expect(command).toMatchObject({
      command: "\"C:\\Users\\Q A\\AppData\\Roaming\\npm\\codex.CMD\" debug models --bundled \"C:\\a b\"",
      args: [],
      shell: true,
    })
  })

  it("rejects tokens cmd.exe would reinterpret", () => {
    expect(Either.isLeft(run("C:\\npm\\pi.cmd", ["install", "%PATH%"], "win32"))).toBe(true)
    expect(Either.isLeft(run("C:\\npm\\pi.cmd", ["install", "a\"b"], "win32"))).toBe(true)
  })
})
