import { describe, expect, it } from "vitest"
import { startingChoices, type StartingCandidate } from "./starting-choices"

const candidate = (name: string, speed: number | null, meetsTarget = false) => ({ name, speed, meetsTarget })
const choose = (...candidates: readonly (StartingCandidate & { readonly name: string })[]) => {
  const { choices, speedUnknown } = startingChoices(candidates, (entry) => entry)
  return [choices.map(({ name }) => name), speedUnknown]
}

describe("the models to start with", () => {
  it("keeps the service's order among those that reach the target speed", () => {
    expect(choose(candidate("smart", 12, true), candidate("fast", 80, true), candidate("slow", 3))).toEqual([["smart", "fast"], false])
  })
  it("leads with the fastest where none reaches it, so a smarter model at 1 tok/s never does", () => {
    expect(choose(candidate("smart", 1), candidate("quick", 8), candidate("unmeasured", null))).toEqual([["quick", "smart"], false])
  })
  it("offers what fits where no speed can be measured, and at most three", () => {
    expect(choose(...["a", "b", "c", "d"].map((name) => candidate(name, null)))).toEqual([["a", "b", "c"], true])
    expect(choose()).toEqual([[], false])
  })
})
