import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { findExecutable, findExecutableInEnvironment } from "./executable"

const npmGlobalDirectory = () => {
  const directory = mkdtempSync(join(tmpdir(), "magnitude-npm-shims-"))
  for (const file of ["codex", "codex.cmd", "codex.ps1"]) writeFileSync(join(directory, file), "")
  return directory
}

describe("findExecutable", () => {
  it("never resolves npm's extensionless POSIX shim as a Windows executable", () => {
    const directory = npmGlobalDirectory()
    expect(findExecutable("codex", directory, "win32", ".com;.exe;.bat;.cmd")).toBe(join(directory, "codex.cmd"))
  })

  it("prefers earlier PATHEXT extensions and earlier PATH entries on Windows", () => {
    const first = mkdtempSync(join(tmpdir(), "magnitude-path-first-"))
    const second = npmGlobalDirectory()
    writeFileSync(join(second, "codex.exe"), "")
    expect(findExecutable("codex", `${first};${second}`, "win32", ".exe;.cmd")).toBe(join(second, "codex.exe"))
    writeFileSync(join(first, "codex.cmd"), "")
    expect(findExecutable("codex", `${first};${second}`, "win32", ".exe;.cmd")).toBe(join(first, "codex.cmd"))
  })

  it("ignores Windows directories named like an executable", () => {
    const directory = mkdtempSync(join(tmpdir(), "magnitude-path-dir-"))
    mkdirSync(join(directory, "codex.cmd"))
    expect(findExecutable("codex", directory, "win32", ".cmd")).toBeUndefined()
  })
})

describe("findExecutableInEnvironment", () => {
  it("reads Windows PATH and PATHEXT without regard to their case", () => {
    const directory = mkdtempSync(join(tmpdir(), "magnitude-path-env-"))
    writeFileSync(join(directory, "bun.exe"), "")
    expect(findExecutableInEnvironment("bun", { Path: directory, PathExt: ".exe" }, "win32")).toBe(join(directory, "bun.exe"))
    expect(findExecutableInEnvironment("bun", {}, "win32")).toBeUndefined()
  })
})
