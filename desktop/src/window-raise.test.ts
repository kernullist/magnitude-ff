import { describe, expect, it } from "vitest"
import { raiseWindow, showQuestionOnTop, type RaisableWindow } from "./window-raise"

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

describe("showing a question", () => {
  const target = (state: { minimized?: boolean; visible?: boolean; destroyed?: boolean }) => {
    const { calls, window } = recording(state.minimized ?? false)
    return { calls, window: { ...window, isVisible: () => state.visible ?? false, isDestroyed: () => state.destroyed ?? false } }
  }

  it("keeps the window on top until the question closes, without taking focus", async () => {
    const { calls, window } = target({ visible: true })
    const answer = await showQuestionOnTop(window, async parent => { calls.push(parent === window ? "asked" : "alone"); return 1 })
    expect(answer).toBe(1)
    expect(calls).toEqual(["alwaysOnTop true", "asked", "alwaysOnTop false"])
  })

  it("restores a minimized window, and lets go when the question fails", async () => {
    const { calls, window } = target({ minimized: true })
    await expect(showQuestionOnTop(window, () => Promise.reject(new Error("no display")))).rejects.toThrow("no display")
    expect(calls).toEqual(["restore", "alwaysOnTop true", "alwaysOnTop false"])
  })

  it("stays on top while another question is still open", async () => {
    const { calls, window } = target({ visible: true })
    let close = () => {}
    const first = showQuestionOnTop(window, () => new Promise<void>(resolve => { close = resolve }))
    await showQuestionOnTop(window, async () => {})
    expect(calls).not.toContain("alwaysOnTop false")
    close()
    await first
    expect(calls.at(-1)).toBe("alwaysOnTop false")
  })

  it("leaves a hidden or closed window alone", async () => {
    for (const state of [{ visible: false }, { visible: true, destroyed: true }]) {
      const { calls, window } = target(state)
      expect(await showQuestionOnTop(window, async parent => parent)).toBeUndefined()
      expect(calls).toEqual([])
    }
  })
})
