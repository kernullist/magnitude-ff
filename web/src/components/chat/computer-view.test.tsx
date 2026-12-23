import { renderToStaticMarkup } from "react-dom/server"
import { Option, Schema } from "effect"
import { describe, expect, it } from "vitest"
import { ChatAssistantMessage, ComputerViewState } from "@magnitudedev/sdk"
import { responseActivity } from "./activity"
import { ComputerViewControl } from "./computer-view"
import { ChatResponse } from "./response"

const state = (encoded: unknown) => Schema.decodeUnknownSync(ComputerViewState)(encoded)
const download = { name: "Reader", version: "1", publisher: "NVIDIA", source: "https://example.com", bytes: 200 }
const control = (encoded: unknown, patch: { on?: boolean; toolsSupported?: boolean } = {}) => renderToStaticMarkup(
  <ComputerViewControl on={false} toolsSupported onChange={() => {}} install={() => {}} state={state(encoded)} {...patch} />)

describe("looking at the computer from the composer", () => {
  it("is not offered where it cannot work", () => {
    expect(control({ type: "unavailable", reason: "desktop_app_required" })).toBe("")
  })
  it("is off until chosen, and says so when on", () => {
    expect(control({ type: "ready" })).toContain('aria-pressed="false"')
    expect(control({ type: "ready" }, { on: true })).toContain('aria-pressed="true"')
  })
  it("cannot be turned on for a model without tools, but can still be turned off", () => {
    expect(control({ type: "ready" }, { toolsSupported: false })).toContain("disabled")
    expect(control({ type: "ready" }, { toolsSupported: false, on: true })).not.toContain('disabled=""')
  })
  it("shows how far the download is and why it failed", () => {
    expect(control({ type: "installing", package: download, completedBytes: 50 })).toContain("25%")
    expect(control({ type: "not_installed", package: download, failure: "No room." })).toContain("No room.")
  })
})

const time = { started: 1, ended: 2 }
const tool = (outcome?: unknown) => ({ type: "tool", callId: "0", tool: "list_windows", arguments: "{}", time, ...(outcome ? { outcome } : {}) })
const response = (content: unknown, ended = true) => Schema.decodeUnknownSync(ChatAssistantMessage)({
  type: "assistant", id: "r", model: "m", settings: { systemPrompt: "", stop: [] }, started: 0, content,
  ...(ended ? { end: { time: 3, outcome: { type: "stopped", by: "user" } } } : {}),
})
const html = (message: ChatAssistantMessage) => renderToStaticMarkup(<ChatResponse response={message} notify={() => {}} />)

describe("what a response looked at", () => {
  it("lists each look, and keeps text on either side of it apart", () => {
    const shown = html(response([
      { type: "text", text: "Let me look.", time }, tool({ type: "succeeded", summary: "Listed 2 windows" }), { type: "text", text: "Done.", time },
    ]))
    expect(shown).toContain("Listed 2 windows")
    expect(shown).toContain("<p>Let me look.</p>")
    expect(shown).toContain("<p>Done.</p>")
  })
  it("shows a refusal, and a look its response ended before", () => {
    expect(html(response([tool({ type: "failed", message: "The user did not allow it." })]))).toContain("The user did not allow it.")
    expect(html(response([tool()]))).toContain("Stopped")
  })
  it("says it is looking while a tool runs, and that the next turn is starting after", () => {
    const generating = Option.some({ phase: { _tag: "generating" as const }, progress: Option.none() })
    expect(responseActivity(response([tool()], false), generating)).toBe("looking")
    expect(responseActivity(response([tool({ type: "succeeded", summary: "x" })], false), generating)).toBe("starting")
  })
})
