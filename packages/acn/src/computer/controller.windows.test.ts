import { existsSync } from "node:fs"
import { mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { nativeWindowsJobOwnerLayer, nativeWindowsPrivatePipesLayer } from "@magnitudedev/utils/windows-native"
import { Effect, Either, Layer, Option } from "effect"
import { describe, expect, it } from "vitest"
import { startController } from "./controller"
import { isReadableWindow, mayShow } from "./screen"
import { processExecutable } from "./windows-process"

// Runs the real controller, which is downloaded and never part of the repository:
//   MAGNITUDE_TEST_COMPUTER_CONTROLLER=<computer_controller.exe> MAGNITUDE_NATIVE_HOST=<desktop-host.node>
const executable = process.env.MAGNITUDE_TEST_COMPUTER_CONTROLLER ?? ""
const native = process.env.MAGNITUDE_NATIVE_HOST ?? ""

describe.runIf(process.platform === "win32" && existsSync(executable) && existsSync(native))("the real controller", () => {
  const layer = Layer.mergeAll(BunFileSystem.layer, BunPath.layer, nativeWindowsJobOwnerLayer(native), nativeWindowsPrivatePipesLayer(native))

  it("answers for as long as its scope is open, may only read, and leaves nothing behind", async () => {
    const root = await mkdtemp(join(tmpdir(), "magnitude-controller-"))
    try {
      await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
        const controller = yield* startController(executable, root)
        const windows = (yield* controller.windows).filter(isReadableWindow)
        yield* Effect.sleep("500 millis")
        const shown = windows.filter((window) => mayShow(Option.flatMap(window.pid, processExecutable), []))
        if (shown.length > 0) expect((yield* Effect.either(controller.read(shown[0]!.root_id)))._tag).toBe("Right")
        const missing = yield* Effect.either(controller.read("root_missing000000"))
        expect(Either.isLeft(missing) && Option.isSome(missing.left.code)).toBe(true)
        expect(yield* Effect.promise(() => readdir(join(root, "run")))).toHaveLength(1)
      })).pipe(Effect.provide(layer)))
      expect(await readdir(join(root, "run"))).toEqual([])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 60_000)
})
