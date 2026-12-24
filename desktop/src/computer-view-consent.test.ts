import { Effect, Fiber } from "effect"
import { describe, expect, it } from "vitest"
import { computerViewQuestion, makeComputerViewConsent } from "./computer-view-consent"

describe("computer view consent", () => {
  it("allows only on the button that says so", async () => {
    for (const [response, reply] of [[0, { _tag: "Declined" }], [1, { _tag: "Done" }], [2, { _tag: "Declined" }]] as const) {
      const consent = makeComputerViewConsent(async () => ({ response }))
      expect(await Effect.runPromise(consent.ask("a"))).toEqual(reply)
    }
    expect(computerViewQuestion().buttons?.[1]).toBe("Allow")
    expect(computerViewQuestion().defaultId).toBe(0)
    expect(computerViewQuestion().cancelId).toBe(0)
  })
  it("closes a withdrawn question as a refusal, even if it was answered at that moment", async () => {
    const consent = makeComputerViewConsent(({ signal }) => new Promise((resolve) => signal!.addEventListener("abort", () => resolve({ response: 1 }))))
    const asked = Effect.runPromise(consent.ask("a"))
    await Effect.runPromise(consent.withdraw("another"))
    await Effect.runPromise(consent.withdraw("a"))
    expect(await asked).toEqual({ _tag: "Declined" })
  })
  it("closes when the service that asked is gone", async () => {
    let closed = false
    const consent = makeComputerViewConsent(({ signal }) => new Promise(() => signal!.addEventListener("abort", () => { closed = true })))
    await Effect.runPromise(Effect.gen(function* () {
      const asking = yield* Effect.fork(consent.ask("a"))
      yield* Effect.sleep("10 millis")
      yield* Fiber.interrupt(asking)
    }))
    expect(closed).toBe(true)
  })
  it("never takes a question that could not be shown for a yes", async () => {
    const consent = makeComputerViewConsent(() => Promise.reject(new Error("no display")))
    expect((await Effect.runPromise(consent.ask("a")))._tag).toBe("Failed")
  })
})
