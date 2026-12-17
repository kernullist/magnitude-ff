import { describe, expect, it } from "vitest"
import { FetchHttpClient, HttpClient } from "@effect/platform"
import { Effect, Layer } from "effect"
import { join } from "node:path"
import { binarySource, icnHttpClient } from "./layer"
import { ACN_VERSION } from "../version"

describe("icnHttpClient", () => {
  it("sends ICN requests without Bun's five-minute fetch deadline", async () => {
    const inits: RequestInit[] = []
    const fetch = ((_: string | URL | Request, init?: RequestInit) => {
      inits.push(init ?? {})
      return Promise.resolve(new Response("{}"))
    }) as typeof globalThis.fetch
    await Effect.runPromise(
      HttpClient.get("http://127.0.0.1:1/api/v1/candidates/inspect").pipe(
        Effect.provide(icnHttpClient.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch)))),
      ),
    )
    expect(inits).toHaveLength(1)
    expect(inits[0]).toMatchObject({ timeout: false })
  })
})

describe.skipIf(ACN_VERSION.includes("+dev."))("binarySource", () => {
  const service = join("/opt", "Magnitude", "resources", "magnitude-service")
  const bundled = join("/opt", "Magnitude", "resources", "inference", "installation.json")

  it("uses the engine a build ships beside its service instead of the hosted release", () => {
    expect(binarySource("/data", {}, service, path => path === bundled)).toEqual({ _tag: "Installation", path: bundled })
  })

  it("downloads this version's hosted release when no engine ships beside the service", () => {
    expect(binarySource("/data", {}, service, () => false)).toMatchObject({ _tag: "Release", version: ACN_VERSION, dataDir: "/data" })
  })

  it("prefers an explicitly named installation over the shipped engine", () => {
    expect(binarySource("/data", { MAGNITUDE_ICN_PATH: " /engine/installation.json " }, service, () => true))
      .toEqual({ _tag: "Installation", path: "/engine/installation.json" })
  })
})
