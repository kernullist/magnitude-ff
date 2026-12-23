import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { copyFile, mkdir, mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { FetchHttpClient } from "@effect/platform"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { GlobalStorage, makeGlobalStorage } from "@magnitudedev/storage"
import { Effect, Fiber, Layer, Option, Stream } from "effect"
import { describe, expect, it } from "vitest"
import { AcnOwner } from "../application-owner"
import { AcnChanges } from "../changes"
import { AcnServiceLifecycle, type AcnServiceLifecycleApi } from "../service-lifecycle"
import { controllerPackage } from "./package"
import { ComputerView, ComputerViewLive } from "./view"

// The whole of looking at the computer but the question, over the real controller. See `controller.windows.test.ts`.
const executable = process.env.MAGNITUDE_TEST_COMPUTER_CONTROLLER ?? ""

/** The controllers running from this installation. */
const running = (root: string) => execFileSync("powershell.exe", ["-NoProfile", "-Command",
  "@(Get-CimInstance Win32_Process -Filter \"Name='computer_controller.exe'\" | Where-Object { $_.ExecutablePath -like ($env:MAGNITUDE_TEST_ROOT + '*') }).Count",
], { env: { ...process.env, MAGNITUDE_TEST_ROOT: root } }).toString().trim()

describe.runIf(process.platform === "win32" && existsSync(executable) && existsSync(process.env.MAGNITUDE_NATIVE_HOST ?? ""))("looking with the real controller", () => {
  it("leaves none running once a response is over, nor when one is stopped while it starts", async () => {
    const root = await mkdtemp(join(tmpdir(), "magnitude-view-"))
    const directory = join(root, "computer", `noca-${controllerPackage.version}`)
    await mkdir(directory, { recursive: true })
    await copyFile(executable, join(directory, "computer_controller.exe"))
    const layer = ComputerViewLive.pipe(Layer.provide(Layer.mergeAll(
      BunFileSystem.layer,
      BunPath.layer,
      FetchHttpClient.layer,
      Layer.succeed(GlobalStorage, GlobalStorage.of(makeGlobalStorage({ root }))),
      Layer.succeed(AcnChanges, { publish: () => Effect.void, stream: Stream.empty }),
      Layer.succeed(AcnOwner, {
        awaitStart: Effect.void, awaitShutdown: Effect.never, reportHealth: () => Effect.void,
        ownerState: Stream.make({ owner: "Desktop" as const, capabilities: ["ConfirmComputerView" as const], updates: Option.none(), loginStartup: Option.none() }),
        request: () => Effect.succeed({ _tag: "Done" as const }),
      }),
      Layer.succeed(AcnServiceLifecycle, { awaitStopping: Effect.never } as unknown as AcnServiceLifecycleApi),
    )))
    try {
      await Effect.runPromise(Effect.gen(function* () {
        const view = yield* ComputerView
        expect((yield* view.state)._tag).toBe("ready")
        const look = Effect.scoped(Effect.flatMap(view.session, (session) => Effect.zipLeft(
          session.run("list_windows", "{}"),
          Effect.sync(() => expect(running(root)).not.toBe("0")),
        )))
        const stopped = yield* Effect.fork(look)
        while (running(root) === "0") yield* Effect.sleep("50 millis")
        expect(stopped.unsafePoll()).toBeNull()
        yield* Fiber.interrupt(stopped)
        expect(running(root)).toBe("0")
        expect((yield* look)._tag).toBe("succeeded")
        expect(running(root)).toBe("0")
        expect(yield* Effect.promise(() => readdir(join(root, "computer", "run")))).toEqual([])
      }).pipe(Effect.provide(layer)))
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 60_000)
})
