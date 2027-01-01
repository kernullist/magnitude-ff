import { describe, expect, it } from "vitest"
import { raiseForQuestion, raiseWindow, type RaisableWindow } from "./window-raise"

const recording = (minimized: boolean) => {
  const calls: string[] = []
  const window: RaisableWindow = {
    isMinimized: () => minimized,
    restore: () => { calls.push("restore") },
    show: () => { calls.push("show") },
    focus: () => { calls.push("focus") },
    setAlwaysOnTop: (flag: boolean) => { calls.push(`alwaysOnTop ${flag}`) },
  }
  const application = { focus: (options?: { steal: boolean }) => { calls.push(`app focus${options?.steal ? " steal" : ""}`) } }
  return { calls, window, application }
}

describe("raising the window", () => {
  it("takes focus on Windows by making the window topmost only while it focuses", () => {
    const { calls, window, application } = recording(true)
    raiseWindow(window, application, "win32")
    expect(calls).toEqual(["restore", "alwaysOnTop true", "show", "focus", "alwaysOnTop false"])
  })

  it("activates the app on macOS even while another app is active", () => {
    const { calls, window, application } = recording(false)
    raiseWindow(window, application, "darwin")
    expect(calls).toEqual(["show", "app focus steal", "focus"])
  })

  it("restores, shows and focuses on Linux", () => {
    const { calls, window, application } = recording(true)
    raiseWindow(window, application, "linux")
    expect(calls).toEqual(["restore", "show", "focus"])
  })
})

describe("raising the window for a question", () => {
  const asked = (state: { minimized?: boolean; visible?: boolean; destroyed?: boolean }) => {
    const { calls, window, application } = recording(state.minimized ?? false)
    const target = { ...window, isVisible: () => state.visible ?? false, isDestroyed: () => state.destroyed ?? false }
    return { calls, target, parent: raiseForQuestion(target, application, "win32") }
  }

  it("brings a window forward that is behind others or minimized", () => {
    const behind = asked({ visible: true })
    expect(behind.parent).toBe(behind.target)
    expect(behind.calls).toEqual(["alwaysOnTop true", "show", "focus", "alwaysOnTop false"])
    const minimized = asked({ minimized: true })
    expect(minimized.parent).toBe(minimized.target)
    expect(minimized.calls[0]).toBe("restore")
  })

  it("leaves a hidden or closed window alone", () => {
    for (const state of [{ visible: false }, { visible: true, destroyed: true }]) {
      const { calls, parent } = asked(state)
      expect(parent).toBeUndefined()
      expect(calls).toEqual([])
    }
    expect(raiseForQuestion(undefined, { focus: () => {} }, "win32")).toBeUndefined()
  })
})
