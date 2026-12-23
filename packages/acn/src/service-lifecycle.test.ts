import { Effect, Either, Fiber, Option } from "effect"
import { describe, expect, it } from "vitest"
import { makeAcnServiceLifecycle } from "./service-lifecycle"

describe("AcnServiceLifecycle", () => {
  it("keeps readiness, RPC availability, and stopping coherent", async () => {
    const result = await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      const lifecycle = yield* makeAcnServiceLifecycle()
      yield* lifecycle.reportStarting("Resolving", Option.none())
      const starting = yield* lifecycle.state
      yield* lifecycle.becomeReady({ local: Effect.die("unused RPC"), remote: Option.none() }, Option.none())
      const ready = yield* lifecycle.state
      expect(yield* lifecycle.beginStopping({ reason: "replacement" })).toBe(true)
      expect(yield* lifecycle.beginStopping({ reason: "fatal" })).toBe(false)
      return { starting, ready, stopping: yield* lifecycle.state }
    })))
    expect(result.starting._tag).toBe("Starting")
    expect(result.ready._tag).toBe("Ready")
    expect(result.stopping).toMatchObject({ _tag: "Stopping", reason: "replacement" })
  })

  it("can stop during startup", async () => {
    await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      const lifecycle = yield* makeAcnServiceLifecycle()
      expect(yield* lifecycle.beginStopping({ reason: "startup-failed" })).toBe(true)
      expect((yield* lifecycle.awaitStopping)._tag).toBe("Stopping")
    })))
  })
  it("starts no step once stopping, and cuts one short, waiting for its cleanup", async () => {
    await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      const lifecycle = yield* makeAcnServiceLifecycle()
      const events: string[] = []
      const slow = Effect.never.pipe(
        Effect.onInterrupt(() => Effect.zipRight(Effect.sleep("80 millis"), Effect.sync(() => { events.push("cleaned") }))),
      )
      expect(yield* lifecycle.unlessStopping(Effect.succeed(1))).toEqual(Option.some(1))
      expect(yield* Effect.either(lifecycle.unlessStopping(Effect.fail("no")))).toEqual(Either.left("no"))

      // Its caller being interrupted ends it too, and waits for it just the same.
      const caller = yield* Effect.fork(lifecycle.unlessStopping(slow).pipe(
        Effect.onInterrupt(() => Effect.sync(() => { events.push("went on") })),
      ))
      yield* Effect.sleep("20 millis")
      yield* Fiber.interrupt(caller)
      expect(events).toEqual(["cleaned", "went on"])

      const cut = yield* Effect.fork(lifecycle.unlessStopping(slow))
      yield* Effect.sleep("20 millis")
      yield* lifecycle.beginStopping({ reason: "fatal" })
      expect(yield* Fiber.join(cut)).toEqual(Option.none())
      expect(events).toEqual(["cleaned", "went on", "cleaned"])

      expect(yield* lifecycle.unlessStopping(Effect.sync(() => { events.push("started") }))).toEqual(Option.none())
      expect(events).toHaveLength(3)
    })))
  })
})
