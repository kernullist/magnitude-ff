import { EventEmitter } from "node:events"
import type { WebContents } from "electron"
import { expect, it, vi } from "vitest"
import { keepOnOwnPage } from "./window-navigation"

it("lets the window load its own page again and go nowhere else", () => {
  const contents = Object.assign(new EventEmitter(), { getURL: () => "magnitude://app/index.html" })
  keepOnOwnPage(contents as unknown as WebContents)
  const prevented = (url: string) => {
    const event = { url, preventDefault: vi.fn() }
    contents.emit("will-navigate", event)
    return event.preventDefault.mock.calls.length > 0
  }
  expect(prevented("magnitude://app/index.html")).toBe(false)
  for (const url of ["https://example.com/", "file:///C:/dropped.txt", "magnitude://app/other.html", "magnitude://app/index.html?x"]) expect(prevented(url), url).toBe(true)
})
