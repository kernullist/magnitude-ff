import { readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { Option } from "effect"
import { afterEach, describe, expect, it } from "vitest"
import { formattingLocale, getLanguage, initializeLanguage, messageParts, serviceText, setLanguagePreference, subscribeLanguage, t } from "."
import { serviceKorean } from "./korean/service"
import { formatServicePortFailure, occupiedMessage } from "../../../daemon-management/src/desktop-native/service-port"
import { formatPortAccessDeniedMessage } from "../../../storage/src/config/service-port"

afterEach(() => initializeLanguage("system", "en"))

describe("the language shown", () => {
  it("is the system's until one is chosen, and English where the system's isn't written", () => {
    expect(getLanguage()).toBe("en")
    for (const [tag, language] of [["ko", "ko"], ["ko-KR", "ko"], ["en-US", "en"], ["ja-JP", "en"], ["kok-IN", "en"]] as const) {
      initializeLanguage("system", tag)
      expect(getLanguage(), tag).toBe(language)
      expect(formattingLocale()).toBeUndefined()
    }
    initializeLanguage("en", "ko-KR")
    expect([getLanguage(), formattingLocale()]).toEqual(["en", "en"])
    initializeLanguage("ko", "de-DE")
    expect([getLanguage(), formattingLocale()]).toEqual(["ko", "ko"])
  })

  it("tells those who listen when it changes, and only then", () => {
    let told = 0
    const stop = subscribeLanguage(() => { told += 1 })
    setLanguagePreference("ko")
    setLanguagePreference("ko")
    expect([told, t("Cancel")]).toEqual([1, "취소"])
    stop()
    setLanguagePreference("en")
    expect([told, t("Cancel")]).toEqual([1, "Cancel"])
  })
})

describe("text", () => {
  it("puts its values where each language wants them", () => {
    const text = () => t("Optimizing for {device}…", { device: "RTX {x} $& 4060" })
    expect(text()).toBe("Optimizing for RTX {x} $& 4060…")
    setLanguagePreference("ko")
    expect(text()).toBe("RTX {x} $& 4060에 맞게 최적화하는 중…")
    const mark = { mark: true }
    expect(messageParts("{length} context", { length: mark })).toEqual(["컨텍스트 ", mark])
  })

  it("never shows the note that tells two meanings apart", () => {
    expect(t("High@@fidelity")).toBe("High")
  })
})

describe("what the service says", () => {
  it("is translated where it is known, and shown as it came otherwise", () => {
    const said = ["Trained for Qwen3.5 4B", "In this repository", "Something new."]
    expect(said.map(serviceText)).toEqual(said)
    setLanguagePreference("ko")
    expect(said.map(serviceText)).toEqual(["Qwen3.5 4B용으로 학습됨", "이 저장소에 있음", "Something new."])
  })

  it("is matched where it holds something of its own, and nothing like it is", () => {
    setLanguagePreference("ko")
    const said = [
      ...(["win32", "darwin", "linux"] as const).flatMap((platform) => [
        occupiedMessage(11400, true, platform), occupiedMessage(11400, false, platform), formatPortAccessDeniedMessage("127.0.0.1:80", 80, platform),
        formatServicePortFailure(80, { _tag: "Unavailable", code: Option.none() }, platform),
      ]),
      "Magnitude couldn't download its inference engine (HTTP 404 from releases.magnitude.dev). This release isn't available for download. Update Magnitude, or try again later.",
      "a.png is larger than 500 KB.", "Read-only mode was enabled: shell was not allowed.", "There is no window 3.", "C:\\a.bin is a binary file, not text.",
      'Configured network.bind "10.0.0.9" is not available on this computer. Listening on 127.0.0.1 only until you choose an available address and restart.',
      'Ignoring network.bind "lan": it must be an IP address. Listening on all interfaces.',
      "Running on GPU 1. Multi-GPU sharding is not supported for MoE models.", "Fits on GPU 2. Splitting over PCIe would be slower.", "Running on GPU 1.",
      "The download of Magnitude 0.4.0 did not match its signed size and checksum, so it was not installed.",
      "C:\\models doesn't exist.", "/mnt/a isn't a folder.", "models isn't an absolute folder path.",
    ]
    for (const text of said) {
      expect(serviceText(text), text).toMatch(/[가-힣]/)
      expect(serviceText(text), text).not.toMatch(/\$\d/)
    }
    expect(serviceText("The model Foo doesn't exist.")).toBe("The model Foo doesn't exist.")
  })

  it("is matched by the English the service still writes", () => {
    const root = resolve(import.meta.dirname, "../../../..")
    const written = [
      ...["packages/acn/src", "packages/agent/src", "packages/acn-protocol/src", "packages/daemon-management/src", "packages/icn/src", "desktop/src", "inference/service/server/src/assessment"].flatMap((directory) =>
        readdirSync(join(root, directory), { recursive: true, encoding: "utf8" })
          .filter((path) => /\.(ts|rs)$/.test(path) && !/\.test\.ts$/.test(path))
          .map((path) => readFileSync(join(root, directory, path), "utf8"))),
    ].join("\n").replace(/"\s*\+\s*"/g, "")
    expect(Object.keys(serviceKorean).filter((text) => !written.includes(`"${text}"`))).toEqual([])
  })
})
