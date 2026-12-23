import { Effect, Option } from "effect"
import { describe, expect, it } from "vitest"
import { terminalText } from "./terminal"

describe.runIf(process.platform === "win32")("reading a terminal", () => {
  it("answers none for a process without a window, and does not run what a title says", async () => {
    expect(await Effect.runPromise(terminalText(process.pid, "'; Write-Output hacked; '"))).toEqual(Option.none())
  }, 20_000)
})
