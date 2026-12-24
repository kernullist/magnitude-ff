import { Effect, Option } from "effect"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { LocalModel } from "@magnitudedev/sdk"
import { catalogState, makeCatalogModel, makeHardware, makeInstalledCatalogModel, recommendedModel } from "./fixtures/inference"
import { CliModelsConnection, type CliModelsClient } from "./inference-client"
import { setupModel } from "./inference-runtime"

const progress = (completedBytes: number) => ({
  stage: "downloading" as const, completedBytes, totalBytes: 10_000_000_000, bytesPerSecond: Option.none(),
})
const available = makeCatalogModel()
const downloading = (completedBytes: number) =>
  makeCatalogModel({ acquisitionState: { _tag: "Installing", progress: progress(completedBytes) } })
const residing = (residencyState: unknown): LocalModel => {
  const installed = makeInstalledCatalogModel()
  return { ...installed, acquisitionState: { ...installed.acquisitionState, residencyState } } as LocalModel
}

/** A service whose catalog moves one state on each read, staying at the last. */
const service = (states: readonly LocalModel[], recommendations: { readonly models?: readonly unknown[]; readonly complete?: boolean } = {}) => {
  let read = 0
  const complete = recommendations.complete ?? true
  const models = {
    getCatalog: vi.fn(() => Effect.sync(() => catalogState([states[Math.min(read++, states.length - 1)]!]))),
    getLocalEnvironment: vi.fn(() => Effect.succeed(makeHardware())),
    getRecommendations: vi.fn(() => Effect.succeed({
      complete, measured: complete ? 1 : 0, rungs: 1, roomShortfall: Option.none(), families: [],
      models: recommendations.models ?? [recommendedModel(available).recommendation],
    })),
    syncLocalModel: vi.fn(() => Effect.succeed({ outcome: "Installing" })),
    load: vi.fn(() => Effect.succeed({})),
  }
  return { client: { models } as unknown as CliModelsClient, models }
}

const run = async (client: CliModelsClient, country?: string, json = false) => {
  let stdout = ""
  let stderr = ""
  process.exitCode = 0
  const out = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => { stdout += String(chunk); return true })
  const err = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => { stderr += String(chunk); return true })
  await Effect.runPromise(setupModel(country, { json }, "1 millis").pipe(
    Effect.provideService(CliModelsConnection, { connect: Effect.succeed(client) })))
  // Only these: restoring every mock also forgets what the service was asked.
  out.mockRestore()
  err.mockRestore()
  const exitCode = process.exitCode
  process.exitCode = 0
  return { stdout, stderr, exitCode }
}

afterEach(() => { vi.restoreAllMocks(); process.exitCode = 0 })

describe("models setup", () => {
  const journey = [
    available, available, downloading(0), downloading(5_000_000_000), residing({ _tag: "Unloaded" }),
    residing({ _tag: "Unloaded" }), residing({ _tag: "Requested" }), residing({ _tag: "Ready" }),
  ]

  it("downloads the recommended model, loads it once the download ends, and waits until it is ready", async () => {
    const { client, models } = service(journey)
    const result = await run(client)
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toBe(`${available.modelId} is loaded and ready to use.\n`)
    expect(result.stderr).toContain("Best for this computer:")
    expect(result.stderr).toContain("Downloading: 50% of")
    expect(models.syncLocalModel).toHaveBeenCalledWith({ modelId: available.modelId, context: Option.none() })
    expect(models.load).toHaveBeenCalledTimes(1)
    expect(models.load).toHaveBeenCalledWith({ modelId: available.modelId })
  })

  it("prints one JSON document on stdout", async () => {
    const result = await run(service(journey).client, undefined, true)
    expect(JSON.parse(result.stdout)).toEqual({ modelId: available.modelId, outcome: "Installing" })
  })

  it("passes the country on, and downloads nothing when no model fits", async () => {
    const { client, models } = service([available], { models: [] })
    const result = await run(client, "us")
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain("No recommended model fits this computer's memory and free disk space.")
    expect(models.getRecommendations).toHaveBeenCalledWith({ developerCountry: Option.some("US") })
    expect(models.syncLocalModel).not.toHaveBeenCalled()
  })

  it("fails without loading when the download fails", async () => {
    const { client, models } = service([available, makeCatalogModel({
      acquisitionState: { _tag: "InstallFailed", failure: { _tag: "NetworkUnavailable" } },
    })])
    const result = await run(client)
    expect(result.exitCode).toBe(1)
    expect(result.stdout).toBe("")
    expect(models.load).not.toHaveBeenCalled()
  })

  it("says why a load failed", async () => {
    const { client } = service([available, residing({ _tag: "Unloaded" }),
      residing({ _tag: "Failed", failure: { code: "out_of_memory", message: "Not enough GPU memory", retryable: true } })])
    const result = await run(client)
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain("didn't load: Not enough GPU memory")
  })
})
