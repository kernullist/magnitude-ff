import { Deferred, Duration, Effect, Fiber, Option, Ref, Schema, TestClock, TestContext } from "effect"
import { describe, expect, it } from "vitest"
import { MessageId, SessionId } from "@magnitudedev/acn-protocol"
import { type Controller, ControllerFailed, understood } from "./controller"
import { Node, Root } from "./screen"
import type { TerminalText } from "./terminal"
import { askPerson, type ComputerHost, makeAllowances, makeComputerSessions } from "./view"

const root = (id: string, title: string, pid: number) => Schema.decodeUnknownSync(Root)({
  root_id: id, kind: "window", title, pid, bounds: { width: 10, height: 10 }, transient: false, capabilities: ["semantic_observe"],
})
const field = (value?: string) => value === undefined ? { status: "not_supported" } : { status: "present", value }
const body = Schema.decodeUnknownSync(Node)({ depth: 0, role: "document", name: field("Editor"), value: field(), text: field("meeting at 3"), protected: false })
const programs = new Map([[1, "C:\\Windows\\notepad.exe"], [2, "C:\\x\\1password.exe"], [3, "C:\\x\\WindowsTerminal.exe"], [4, "C:\\x\\chrome.exe"]])

const host = (patch: Partial<ComputerHost> = {}, controller: Partial<Controller> = {}) => ({
  confirm: Effect.succeed(Option.some(true)),
  controller: Effect.succeed<Controller>({
    windows: Effect.succeed([root("tab", "Bank", 2), root("note", "Notes", 1)]),
    read: (id) => Effect.succeed({ nodes: id === "note" ? [body] : [], incomplete: false }),
    ...controller,
  }),
  executable: (pid: number) => Option.fromNullable(programs.get(pid)),
  terminal: () => Effect.succeed(Option.none()),
  own: [],
  ...patch,
} satisfies ComputerHost)
/** A host's controllers, counting those started and those still running. */
const counted = (windows: Controller["windows"], start: Effect.Effect<void, ControllerFailed> = Effect.void) => {
  let started = 0
  let running = 0
  return {
    started: () => started,
    running: () => running,
    start: Effect.gen(function* () {
      yield* Effect.acquireRelease(Effect.sync(() => { started += 1; running += 1 }), () => Effect.sync(() => { running -= 1 }))
      yield* start
      return { windows, read: () => Effect.succeed({ nodes: [body], incomplete: false }) } satisfies Controller
    }),
  }
}
const run = <A>(effect: Effect.Effect<A>) => Effect.runPromise(effect)
const using = <A>(made: ComputerHost, use: (tool: (name: string, input?: string) => Effect.Effect<{ readonly _tag: string } & Record<string, unknown>>) => Effect.Effect<A>) =>
  run(Effect.scoped(Effect.flatMap(Effect.flatten(makeComputerSessions(made)), (session) => use((name, input = "{}") => session.run(name, input)))))

describe("a response's look at the computer", () => {
  it("lists only windows it may see, and reads one by its number", () => using(host(), (tool) => Effect.gen(function* () {
    const listed = yield* tool("list_windows")
    expect(listed.content).toContain('1. "notepad" "Notes"')
    expect(listed.content).not.toContain("Bank")
    expect(listed.summary).toBe("Listed 1 window")
    const read = yield* tool("read_window", '{"window": 1}')
    expect(read.content).toContain("meeting at 3")
    // The summary is stored with the chat, so it says nothing of the window but its program.
    expect(read.summary).toBe("Read 1 element of a notepad window")
  })))

  it("reads no window it has not listed, and explains calls it cannot use", () => using(host(), (tool) => Effect.gen(function* () {
    for (const [name, input] of [["read_window", '{"window": 1}'], ["read_window", '{"window": 0}'], ["read_window", "{"], ["read_window", '{"window": 1.5}'], ["press", "{}"]] as const) {
      expect((yield* tool(name, input))._tag, `${name} ${input}`).toBe("failed")
    }
  })))

  it("reads a terminal from its end, and as any window when that cannot be done", async () => {
    const windows = Effect.succeed([root("t", "build", 3)])
    for (const [latest, seen] of [[Option.some({ text: "ERROR: failed", incomplete: true }), "older output may hold more"], [Option.none<TerminalText>(), "meeting at 3"]] as const) {
      const controller = { windows, read: () => Effect.succeed({ nodes: [body], incomplete: false }) }
      await using(host({ terminal: (pid, title) => Effect.sync(() => { expect([pid, title]).toEqual([3, "build"]); return latest }) }, controller), (tool) => Effect.gen(function* () {
        yield* tool("list_windows")
        expect((yield* tool("read_window", '{"window": 1}')).content).toContain(seen)
      }))
    }
  })

  it("reads a browser again when its page was not there yet, and only once", async () => {
    for (const answers of [[[], [body]], [[], []]] as const) {
      let reads = 0
      await using(host({}, { windows: Effect.succeed([root("b", "Shop", 4)]), read: () => Effect.sync(() => ({ nodes: answers[Math.min(reads++, 1)]!, incomplete: false })) }), (tool) => Effect.gen(function* () {
        yield* tool("list_windows")
        const read = yield* tool("read_window", '{"window": 1}')
        expect(read._tag).toBe("succeeded")
        expect(String(read.content).includes("meeting at 3")).toBe(answers[1].length > 0)
      }))
      expect(reads).toBe(2)
    }
  })

  it("asks once, at the first tool, and reads nothing when refused or when nobody could be asked", async () => {
    for (const answer of [Option.some(false), Option.none<boolean>()]) {
      let asked = 0
      let reached = 0
      await using(host({ confirm: Effect.sync(() => { asked += 1; return answer }), controller: Effect.sync(() => { reached += 1 }).pipe(Effect.zipRight(Effect.never)) }), (tool) => Effect.gen(function* () {
        expect(asked).toBe(0)
        expect((yield* tool("list_windows"))._tag).toBe("failed")
        expect((yield* tool("list_windows"))._tag).toBe("failed")
      }))
      expect(asked).toBe(1)
      expect(reached).toBe(0)
    }
  })

  it("tells the model the way back from a refusal, by the names its buttons have on screen", async () => {
    await using(host({ confirm: Effect.succeed(Option.some(false)) }), (tool) => Effect.map(tool("list_windows"), (result) => {
      const advice = result._tag === "failed" ? result.advice : ""
      for (const [name, korean] of [["Look at my windows", "내 창 보기"], ["Allow", "허용"]]) {
        expect(advice).toContain(`"${name}" (in Korean: "${korean}")`)
      }
      expect(advice).toContain("The permissions button does not control this")
    }))
  })

  it("lets one response look at a time, and the next once it is over", () => run(Effect.gen(function* () {
    let asked = 0
    const session = yield* makeComputerSessions(host({ confirm: Effect.sync(() => { asked += 1; return Option.some(true) }) }), "200 millis")
    yield* Effect.scoped(Effect.gen(function* () {
      const first = yield* session
      const second = yield* session
      expect((yield* first.run("list_windows", "{}"))._tag).toBe("succeeded")
      expect(yield* second.run("list_windows", "{}")).toMatchObject({ _tag: "failed", message: expect.stringContaining("Another chat") })
      expect(asked).toBe(1)
    }))
    yield* Effect.scoped(Effect.flatMap(session, (next) => Effect.map(next.run("list_windows", "{}"), (result) => expect(result._tag).toBe("succeeded"))))
  })))

  it("waits for a look whose response is over but whose controller is still ending", () => run(Effect.gen(function* () {
    const controller = Effect.as(Effect.addFinalizer(() => Effect.sleep("300 millis")), { windows: Effect.succeed([]), read: () => Effect.die("Unused") } satisfies Controller)
    const session = yield* makeComputerSessions(host({ controller }))
    const look = Effect.scoped(Effect.flatMap(session, (one) => one.run("list_windows", "{}")))
    const first = yield* Effect.fork(look)
    yield* Effect.sleep("100 millis")
    expect((yield* look)._tag).toBe("succeeded")
    yield* Fiber.join(first)
  })))

  it("frees the computer when a response is stopped while the person is still being asked", () => run(Effect.gen(function* () {
    const asking = yield* Deferred.make<void>()
    const waits = yield* Ref.make(true)
    const session = yield* makeComputerSessions(host({
      confirm: Effect.flatMap(Ref.get(waits), (wait) => wait ? Effect.zipRight(Deferred.succeed(asking, undefined), Effect.never) : Effect.succeed(Option.some(true))),
    }))
    const stopped = yield* Effect.fork(Effect.scoped(Effect.flatMap(session, (one) => one.run("list_windows", "{}"))))
    yield* Deferred.await(asking)
    yield* Fiber.interrupt(stopped)
    yield* Ref.set(waits, false)
    expect((yield* Effect.scoped(Effect.flatMap(session, (next) => next.run("list_windows", "{}"))))._tag).toBe("succeeded")
  })))

  it("starts a controller that stopped answering again, once, but not one that refused", async () => {
    for (const [code, starts] of [[Option.none<string>(), 2], [Option.some("root_gone"), 1]] as const) {
      const controllers = counted(Effect.fail(new ControllerFailed({ message: "No answer.", code })))
      await using(host({ controller: controllers.start }), (tool) => Effect.map(tool("list_windows"), (result) => {
        expect(result._tag).toBe("failed")
        expect(controllers.running()).toBe(starts === 1 ? 1 : 0)
      }))
      expect([controllers.started(), controllers.running()]).toEqual([starts, 0])
    }
  })
})

describe("odd answers", () => {
  it("leave out only the window or element that cannot be understood", () => {
    const good = { root_id: "a", kind: "window", title: "Notes", pid: 1, transient: false, capabilities: [] }
    expect(understood(Root, [good, { ...good, transient: null }, null, "x"]).map(({ root_id }) => root_id)).toEqual(["a"])
    // One whose protection is unknown is not shown as if it had none.
    expect(understood(Node, [{ depth: 0, role: "edit", name: field("Password"), value: field("hunter2"), text: field(), protected: null }])).toEqual([])
  })
})

describe("the controller of a response", () => {
  it("is started once for all its tools, and ends with it before the next response may look", () => run(Effect.gen(function* () {
    const controllers = counted(Effect.succeed([root("note", "Notes", 1)]))
    const session = yield* makeComputerSessions(host({ controller: controllers.start }))
    for (const total of [1, 2]) {
      yield* Effect.scoped(Effect.flatMap(session, (one) => Effect.gen(function* () {
        expect(controllers.running()).toBe(0)
        yield* one.run("list_windows", "{}")
        yield* one.run("read_window", '{"window": 1}')
        expect([controllers.started(), controllers.running()]).toEqual([total, 1])
      })))
      expect(controllers.running()).toBe(0)
    }
  })))

  it("ends when the response is stopped while it is still starting, and when its start fails", () => run(Effect.gen(function* () {
    for (const start of [Effect.never, Effect.fail(new ControllerFailed({ message: "No.", code: Option.none() }))]) {
      const controllers = counted(Effect.succeed([]), start)
      const session = yield* makeComputerSessions(host({ controller: controllers.start }))
      yield* Effect.scoped(Effect.gen(function* () {
        const looking = yield* Effect.fork(Effect.flatMap(session, (one) => one.run("list_windows", "{}")))
        yield* Effect.sleep("20 millis")
        yield* Fiber.interrupt(looking)
        expect([controllers.started(), controllers.running()]).toEqual([1, 0])
      }))
    }
  })))
})

describe("a controller that stops answering during a read", () => {
  it("is not asked again for a window only the first one knew", () => run(Effect.gen(function* () {
    const asked: string[] = []
    let made = 0
    const controller = Effect.sync((): Controller => {
      const mine = `run${++made}`
      return {
        windows: Effect.succeed([root(mine, "Notes", 1)]),
        read: (id) => Effect.suspend(() => { asked.push(`${mine}:${id}`); return Effect.fail(new ControllerFailed({ message: "No answer.", code: Option.none() })) }),
      }
    })
    const session = yield* makeComputerSessions(host({ controller }))
    yield* Effect.scoped(Effect.flatMap(session, (one) => Effect.gen(function* () {
      yield* one.run("list_windows", "{}")
      expect((yield* one.run("read_window", '{"window": 1}'))._tag).toBe("failed")
      expect(yield* one.run("read_window", '{"window": 1}')).toMatchObject({ message: "There is no window 1." })
      expect((yield* one.run("list_windows", "{}"))._tag).toBe("succeeded")
    })))
    expect(asked).toEqual(["run1:run1"])
  })))
})

describe("the question at the computer", () => {
  it("is withdrawn when cut short, without waiting long for an app that does not reply", async () => {
    const asked: string[] = []
    const elapsed = await Effect.runPromise(Effect.gen(function* () {
      const question = yield* Effect.fork(askPerson({ request: (request) => Effect.zipRight(Effect.sync(() => { asked.push(request._tag) }), Effect.never) }))
      yield* Effect.sleep("20 millis")
      const [duration] = yield* Effect.timed(Fiber.interrupt(question))
      return Duration.toMillis(duration)
    }).pipe(Effect.timeout("4 seconds")))
    expect(asked).toEqual(["ConfirmComputerView", "WithdrawComputerView"])
    expect(elapsed).toBeLessThan(3_000)
  })
})

describe("allowances", () => {
  it("cover one response of one chat, however often it is asked about, and not for long", () => run(Effect.gen(function* () {
    const { allow, allowed, spend } = yield* makeAllowances
    const [chat, other] = [SessionId.make("chat"), SessionId.make("other")]
    const [a, b] = [MessageId.make("a"), MessageId.make("b")]
    yield* allow(chat, a)
    expect(yield* allowed(chat, b)).toBe(false)
    expect(yield* allowed(other, a)).toBe(false)
    expect(yield* allowed(chat, a)).toBe(true)
    // A replayed request finds what its first try found.
    expect(yield* allowed(chat, a)).toBe(true)
    // Spent, it is gone, even for a chat made again with the same IDs.
    yield* spend(chat, a)
    expect(yield* allowed(chat, a)).toBe(false)
    yield* allow(chat, a)
    yield* TestClock.adjust("2 minutes")
    expect(yield* allowed(chat, a)).toBe(false)
  }).pipe(Effect.provide(TestContext.TestContext))))
})
