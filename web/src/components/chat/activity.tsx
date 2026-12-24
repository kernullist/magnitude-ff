import { useRef } from "react"
import { useNow } from "./shared"
import { DateTime, Option } from "effect"
import {
  type ChatAssistantMessage,
  type LivePhase,
  type LiveResponse,
  tokensPerSecond,
} from "@magnitudedev/sdk"
import { formattingLocale, t } from "@magnitudedev/client-common"
import { CircleNotchIcon } from "@phosphor-icons/react"

const count = (n: number) => Math.floor(n).toLocaleString(formattingLocale())
const rate = (n: number) => n.toLocaleString(formattingLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 })
const bytes = (n: number) => (n / 1024 ** 3).toFixed(1)
const percent = (completed: number, total: number) =>
  total > 0 ? Math.min(100, Math.max(0, Math.floor(completed / total * 100))) : undefined
const elapsed = (ms: number) => {
  const seconds = Math.floor(Math.max(0, ms) / 1000)
  return String(Math.floor(seconds / 60)).padStart(2, "0") + ":" + String(seconds % 60).padStart(2, "0")
}
const phases = () => ({
  starting: t("Starting request"),
  model_queued: t("Waiting for model"),
  preparing_model: t("Preparing model"),
  compiling: t("Compiling kernels"),
  queued: t("Waiting for inference"),
  optimizing: t("Optimizing model"),
  initializing: t("Loading kernels"),
  loading: t("Loading model"),
  finalizing: t("Finalizing model"),
  preparing: t("Preparing prompt"),
  prefill: t("Processing prompt"),
  thinking: t("Thinking@@now"),
  looking: t("Looking at your windows"),
})
const DEFAULT_OPTIMIZING_BUDGET_MS = 60_000
const optimizingText = (budgetMs: number) => budgetMs >= 60_000
  ? t("Optimizing kernels for this device (one-time, up to {minutes} min)", { minutes: Math.max(1, Math.round(budgetMs / 60_000)) })
  : t("Optimizing kernels for this device (one-time, up to {seconds}s)", { seconds: Math.max(1, Math.round(budgetMs / 1000)) })
const substatuses = () => ({
  starting: t("Connecting to inference"),
  model_queued: t("Awaiting model availability"),
  preparing_model: t("Planning device execution"),
  compiling: t("Building kernels for this device (one-time, usually under 1 min)"),
  queued: t("Awaiting execution"),
  initializing: t("Preparing execution graph"),
  loading: t("Importing weights"),
  finalizing: t("Preparing model for inference"),
  preparing: t("Preparing conversation"),
  prefill: "",
  thinking: "",
  looking: t("Answer the question from the Magnitude desktop app if it asks"),
})
type Activity = keyof ReturnType<typeof phases>
const stages = {
  queued: "model_queued",
  preparing: "preparing_model",
  compiling: "compiling",
  optimizing: "optimizing",
  initializing: "initializing",
  loading_weights: "loading",
  finalizing: "finalizing",
} as const

/** What a running response is waiting on, if anything: generating an answer needs no status. */
export const responseActivity = (
  response: ChatAssistantMessage,
  phase: Option.Option<LivePhase>
): Activity | undefined =>
  Option.match(phase, {
    onNone: () => "starting",
    onSome: ({ phase }) => {
      switch (phase._tag) {
        case "queued":
        case "preparing":
        case "prefill":
          return phase._tag
        case "model_loading":
          return stages[phase.stage]
        case "generating": {
          const last = response.content.at(-1)
          // Once a tool has ended, the next turn is on its way until the engine reports on it.
          if (last?._tag === "tool") return Option.isNone(last.outcome) ? "looking" : "starting"
          return last?._tag === "reasoning" ? "thinking" : undefined
        }
      }
    },
  })

export function ChatRequestStatus({
  response,
  live,
}: {
  response: ChatAssistantMessage
  live: Option.Option<LiveResponse>
}) {
  const now = useNow()
  const activity = responseActivity(response, Option.flatMap(live, (r) => r.phase))
  const started = useRef<{ responseId: string; activity: Activity | undefined; at: number }>({
    responseId: response.id,
    activity,
    at: DateTime.toEpochMillis(response.started),
  })
  if (started.current.responseId !== response.id) {
    started.current = { responseId: response.id, activity, at: DateTime.toEpochMillis(response.started) }
  } else if (started.current.activity !== activity) {
    started.current = { responseId: response.id, activity, at: now }
  }
  return <ChatActivityStatus response={response} live={live} now={now} activityStartedAt={started.current.at} />
}
export function ChatActivityStatus({
  response,
  live,
  now,
  activityStartedAt,
}: {
  response: ChatAssistantMessage
  live: Option.Option<LiveResponse>
  now: number
  activityStartedAt?: number
}) {
  const current = Option.flatMap(live, (r) => r.phase)
  const activity = responseActivity(response, current)
  if (!activity || Option.isSome(response.end)) return null
  const reported = Option.getOrUndefined(Option.flatMap(current, (p) => p.progress))
  const load = reported?._tag === "model_loading" ? reported.details : undefined
  const measures: string[] = []
  let progress: number | undefined
  let progressText: string | undefined
  if (activity === "compiling" && load?.kind === "compiling") {
    progress = percent(load.compiled_programs, load.total_programs)
    if (progress !== undefined) progressText = count(load.compiled_programs) + " / " + count(load.total_programs)
  } else if (activity === "optimizing" && load?.kind === "tuning") {
    measures.push(t("{count} tested", { count: count(load.measured_configurations) }))
  } else if (activity === "loading" && load?.kind === "weights") {
    progress = percent(load.completed_bytes, load.total_bytes)
    if (progress !== undefined) progressText = bytes(load.completed_bytes) + " / " + bytes(load.total_bytes) + " GB"
  } else if (activity === "prefill" && reported?._tag === "prefill") {
    progress = percent(reported.completedTokens, reported.totalTokens)
    if (progress !== undefined) progressText = t("{completed} / {total} tokens", { completed: count(reported.completedTokens), total: count(reported.totalTokens) })
    measures.push(t("{count} cached", { count: count(reported.cachedTokens) }))
  } else if (activity === "thinking") {
    const usage = Option.flatMap(live, (r) => r.usage)
    if (Option.isSome(usage)) measures.push(usage.value.completionTokens === 1 ? t("1 token") : t("{count} tokens", { count: count(usage.value.completionTokens) }))
    const speed = Option.flatMap(live, tokensPerSecond)
    if (Option.isSome(speed)) measures.push(rate(speed.value) + " tok/s")
  }
  const phase = phases()[activity]
  const phaseElapsed = Math.max(0, now - (activityStartedAt ?? DateTime.toEpochMillis(response.started)))
  const optimizingBudgetMs = load?.kind === "tuning" && load.budget_ms > 0 ? load.budget_ms : DEFAULT_OPTIMIZING_BUDGET_MS
  const optimizingOverBudget = activity === "optimizing" && phaseElapsed >= optimizingBudgetMs
  const substatus = activity === "optimizing"
    ? optimizingOverBudget
      ? t("Finishing optimization (one-time)")
      : optimizingText(optimizingBudgetMs)
    : substatuses()[activity]
  const timer = activity === "optimizing" && !optimizingOverBudget
    ? `${elapsed(phaseElapsed)} / ${elapsed(optimizingBudgetMs)}`
    : elapsed(phaseElapsed)
  return <div className="chat-request-status mb-2">
    <div role="status" aria-label={phase} className="chat-status-line">
      <CircleNotchIcon aria-hidden="true" className="chat-status-spinner motion-safe:animate-spin" />
      <div className="chat-status-content">
        <span className="chat-status-title chat-status-shimmer">{phase}</span>
        {substatus && <span className="chat-status-work">{substatus}</span>}
        {progress !== undefined && <span className="chat-status-progress">
          <span role="progressbar" aria-label={phase} aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}>{progress}%</span>
          <span>{progressText}</span>
        </span>}
        {measures.map(text => <span key={text} className="chat-status-measure">{text}</span>)}
      </div>
      <time className="chat-status-elapsed" aria-label={t("Activity elapsed time")}>{timer}</time>
    </div>
  </div>
}
