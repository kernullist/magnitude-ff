import { formatStopSequences, parseStopSequences } from "./stop-sequences"
import { useState, type ReactNode } from "react"
import { Option } from "effect"
import { t, type ChatDefaultsKey, type ChatRequestSettings } from "@magnitudedev/client-common"
import { CaretDownIcon, CaretRightIcon } from "@phosphor-icons/react"
import { Input } from "../ui/input"
import { none, number, value } from "./shared"

export function ChangedDot() {
  return (
    <span
      role="img"
      aria-label={t("Changed")}
      className="inline-block size-1.5 shrink-0 rounded-full bg-blue-600 dark:bg-blue-400"
    />
  )
}

function Setting({
  title,
  children,
  value: numberValue,
  changed,
}: {
  title: string
  children: ReactNode
  value?: ReactNode
  changed?: boolean
}) {
  return (
    <div className="mt-5">
      <div className="mb-3 flex items-center justify-between gap-3">
        <span className="inline-flex items-center gap-1.5 text-[13px] font-medium">
          {title}
          {changed && <ChangedDot />}
        </span>
        {numberValue !== undefined && (
          <span className="text-xs tabular-nums text-slate-500 dark:text-slate-400">
            {numberValue}
          </span>
        )}
      </div>
      {children}
    </div>
  )
}

const advancedKeys: ReadonlyArray<ChatDefaultsKey> = [
  "topP",
  "topK",
  "minP",
  "repetitionPenalty",
  "presencePenalty",
  "frequencyPenalty",
  "seed",
  "stop",
]

/** A model's chat settings, each marked when it differs from the model's standard settings. */
export function ChatSettingsFields({
  settings: s,
  patch,
  context,
  contextLimit,
  contextMode,
  onOpenModels,
  maxOutput,
  changed: differs,
}: {
  settings: ChatRequestSettings
  patch: (change: Partial<ChatRequestSettings>) => void
  context?: number
  contextLimit?: number
  contextMode?: "auto-native" | "auto-limited" | "custom"
  onOpenModels?: () => void
  maxOutput?: number
  changed: ReadonlySet<ChatDefaultsKey>
}) {
  const [advanced, setAdvanced] = useState(false)
  const [stopText, setStopText] = useState(() => formatStopSequences(s.stop))
  // Typed text stays as typed while it means these stops; a reset replaces it.
  const shownStopText =
    JSON.stringify(parseStopSequences(stopText)) === JSON.stringify(s.stop)
      ? stopText
      : formatStopSequences(s.stop)
  const changed = (key: ChatDefaultsKey) => differs.has(key)
  // Unset temperature uses the inference service's sampling default.
  const temperature = value(s.temperature) ?? 1
  const defaults = {
    maxOutputTokens: maxOutput,
    topK: 20,
    minP: 0,
    repetitionPenalty: 1,
    presencePenalty: 0,
    frequencyPenalty: 0,
    seed: undefined,
  }
  const numeric = (
    label: string,
    key:
      | "maxOutputTokens"
      | "topK"
      | "minP"
      | "repetitionPenalty"
      | "presencePenalty"
      | "frequencyPenalty"
      | "seed",
    min: number,
    max: number,
    step = 1
  ) => (
    <Setting title={label} changed={changed(key)}>
      <Input
        aria-label={label}
        type="number"
        min={min}
        max={max}
        step={step}
        placeholder={key === "seed" ? t("Random") : "—"}
        disabled={key === "maxOutputTokens" && maxOutput === undefined && Option.isNone(s.maxOutputTokens)}
        value={value(s[key]) ?? defaults[key] ?? ""}
        onChange={(e) =>
          patch({
            [key]:
              e.target.value === ""
                ? none()
                : Option.some(Number(e.target.value)),
          })
        }
      />
    </Setting>
  )
  return (
    <>
      <Setting title={t("System prompt")} changed={changed("systemPrompt")}>
        <textarea
          aria-label={t("System prompt")}
          rows={4}
          maxLength={65_536}
          value={s.systemPrompt}
          onChange={(e) => patch({ systemPrompt: e.target.value })}
          className="w-full resize-y rounded-md border border-slate-300 bg-white px-2.5 py-2 text-[13px] leading-5 outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-900"
        />
      </Setting>
      <Setting
        title={t("Temperature")}
        value={temperature}
        changed={changed("temperature")}
      >
        <input
          aria-label={t("Temperature")}
          type="range"
          min="0"
          max="2"
          step=".1"
          value={temperature}
          onChange={(e) =>
            patch({ temperature: Option.some(Number(e.target.value)) })
          }
          className="w-full accent-blue-700"
        />
        <div className="mt-2 flex justify-between text-[11px] text-slate-500">
          <span>{t("Precise")}</span>
          <span>{t("Creative")}</span>
        </div>
      </Setting>
      {numeric(t("Max output tokens"), "maxOutputTokens", 1, 2_000_000)}
      <div className="mt-6 border-t border-slate-200 pt-4 dark:border-slate-750">
        <button
          type="button"
          onClick={() => setAdvanced(!advanced)}
          aria-expanded={advanced}
          className="flex w-full items-center justify-between text-[13px] font-medium"
        >
          <span className="inline-flex items-center gap-1.5">
            {t("Advanced")}
            {!advanced && advancedKeys.some(changed) && <ChangedDot />}
          </span>
          {advanced ? <CaretDownIcon /> : <CaretRightIcon />}
        </button>
        {advanced && (
          <>
            <Setting title={t("Top P")} value={value(s.topP) ?? 0.95} changed={changed("topP")}>
              <input
                aria-label={t("Top P")}
                type="range"
                min=".01"
                max="1"
                step=".01"
                value={value(s.topP) ?? 0.95}
                onChange={(e) =>
                  patch({ topP: Option.some(Number(e.target.value)) })
                }
                className="w-full accent-blue-700"
              />
            </Setting>
            {numeric(t("Top K"), "topK", 0, 1 << 24)}
            {numeric(t("Min P"), "minP", 0, 1, 0.01)}
            {numeric(
              t("Repetition penalty"),
              "repetitionPenalty",
              0.01,
              100,
              0.01
            )}
            {numeric(t("Presence penalty"), "presencePenalty", -2, 2, 0.1)}
            {numeric(t("Frequency penalty"), "frequencyPenalty", -2, 2, 0.1)}
            {numeric(t("Seed"), "seed", 0, 0xffffffff)}
            <Setting title={t("Stop sequences")} changed={changed("stop")}>
              <textarea
                aria-label={t("Stop sequences")}
                placeholder={t("One sequence per line")}
                rows={3}
                value={shownStopText}
                onChange={(e) => {
                  setStopText(e.target.value)
                  patch({ stop: parseStopSequences(e.target.value) })
                }}
                className="w-full rounded-md border border-slate-300 bg-white p-2 text-[13px] dark:border-slate-700 dark:bg-slate-900"
              />
              <p className="mt-2 text-xs leading-5 text-slate-500">
                {t("One per line. Use {newline} for a newline.", { newline: "\\n" })}
              </p>
            </Setting>
          </>
        )}
      </div>
      <div className="mt-6 border-t border-slate-200 pt-5 dark:border-slate-750">
        <div className="flex items-center justify-between text-[13px]">
          <span className="inline-flex items-center gap-2 font-medium">
            {t("Context window")}
            {contextMode === "custom" && (
              <span className="rounded border border-slate-300 px-1.5 text-[11px] font-medium text-slate-600 dark:border-slate-600 dark:text-slate-300">
                {t("Custom")}
              </span>
            )}
          </span>
          <span className="tabular-nums text-slate-600 dark:text-slate-300">
            {context === undefined
              ? "—"
              : contextLimit === undefined
                ? number(context)
                : t("{context} of {limit}", { context: number(context), limit: number(contextLimit) })}
          </span>
        </div>
        <p className="mt-2 text-xs leading-5 text-slate-500 dark:text-slate-400">
          {contextMode === "custom"
            ? t("Applies to Chat, the local API, and connected coding agents.")
            : contextMode === "auto-limited" || contextLimit !== undefined
              ? t("Largest context that fits on this computer. Lower it to free memory or increase speed.")
              : t("Full context window supported by this model.")}{" "}
          {onOpenModels && (
            <button
              type="button"
              onClick={onOpenModels}
              className="font-medium text-blue-700 hover:underline dark:text-blue-400"
            >
              {t("Change in Models")}
            </button>
          )}
        </p>
      </div>
    </>
  )
}
