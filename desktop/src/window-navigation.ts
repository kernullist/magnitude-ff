import type { WebContents } from "electron"

/** The window shows one page of its own: it may load that page again, and goes nowhere else. */
export const keepOnOwnPage = (contents: Pick<WebContents, "getURL" | "on">): void => {
  contents.on("will-navigate", event => { if (event.url !== contents.getURL()) event.preventDefault() })
}
