import type { App, BrowserWindow } from "electron"

export type RaisableWindow = Pick<BrowserWindow, "isMinimized" | "restore" | "show" | "focus" | "setAlwaysOnTop">

/**
 * Brings the window forward for a link, a second launch, or the tray. Windows refuses focus to a process
 * that isn't in the foreground and only flashes the taskbar button, so the window is briefly made topmost
 * while it takes focus. macOS activates the app even while another one is active.
 */
export const raiseWindow = (window: RaisableWindow, application: Pick<App, "focus">, platform: NodeJS.Platform): void => {
  if (window.isMinimized()) window.restore()
  if (platform === "win32") {
    window.setAlwaysOnTop(true)
    window.show()
    window.focus()
    window.setAlwaysOnTop(false)
    return
  }
  window.show()
  if (platform === "darwin") application.focus({ steal: true })
  window.focus()
}

export type QuestionWindow = Pick<BrowserWindow, "isDestroyed" | "isVisible" | "isMinimized" | "restore" | "setAlwaysOnTop">

const questions = new WeakMap<QuestionWindow, number>()

/**
 * Shows a question on the window, both kept above every other app's until it closes. Raising the window once
 * is not enough: Windows leaves it behind the app the person is using. It takes no focus, so nothing typed
 * elsewhere answers it. A hidden window stays hidden: the question then opens in a window of its own.
 */
export const showQuestionOnTop = async <W extends QuestionWindow, A>(
  window: W | undefined, show: (parent: W | undefined) => Promise<A>,
): Promise<A> => {
  if (!window || window.isDestroyed() || !(window.isVisible() || window.isMinimized())) return show(undefined)
  if (window.isMinimized()) window.restore()
  questions.set(window, (questions.get(window) ?? 0) + 1)
  window.setAlwaysOnTop(true)
  try {
    return await show(window)
  } finally {
    const left = (questions.get(window) ?? 1) - 1
    questions.set(window, left)
    if (left === 0 && !window.isDestroyed()) window.setAlwaysOnTop(false)
  }
}
