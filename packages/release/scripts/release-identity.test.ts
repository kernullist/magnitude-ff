import { readFile, readdir } from "node:fs/promises"
import { join, resolve } from "node:path"
import { describe, expect, it } from "vitest"

const GENERATED_IMPORT =
  /import\s*\{[^}]*\b(?:ACN_COORDINATION_REVISION|MAGNITUDE_VERSION|MAGNITUDE_RPC_VERSION)\b[^}]*\}\s*from/

describe("release identity", () => {
  // Development runs rewrite the generated constants, and a script that imports them holds the old
  // values before its own build regenerates them: the desktop was once stamped 106 beside a service of 105.
  it("is never imported from the generated constants by a release script", async () => {
    const root = resolve(import.meta.dirname)
    const scripts = (await readdir(root, { recursive: true }))
      .map((path) => path.split("\\").join("/"))
      .filter((path) => path.endsWith(".ts") && !path.endsWith(".test.ts"))
    expect(scripts).toContain("build/host.ts")
    const importing = (await Promise.all(scripts.map(async (path) =>
      GENERATED_IMPORT.test(await readFile(join(root, path), "utf8")) ? [path] : []
    ))).flat()
    expect(importing).toEqual([])
  })
})
