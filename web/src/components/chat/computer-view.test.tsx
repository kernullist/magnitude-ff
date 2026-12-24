import { renderToStaticMarkup } from "react-dom/server"
import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import { ComputerViewState } from "@magnitudedev/sdk"
import { ComputerViewControl } from "./computer-view"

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
