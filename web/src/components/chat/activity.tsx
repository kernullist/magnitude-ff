import { useRef } from "react"
import { Atom, Result, useAtomValue } from "@effect-atom/atom-react"
import { Option, Stream } from "effect"
import type { LiveState } from "@magnitudedev/sdk"
import { duration, formattingLocale, t } from "@magnitudedev/client-common"

const tick = Atom.make(Stream.tick("1 second").pipe(Stream.map(() => Date.now())))
const count = (n: number) => Math.floor(n).toLocaleString(formattingLocale())
const bytes = (n: number) => (n / 1024 ** 3).toFixed(1)
const percent = (completed: number, total: number) =>
  total > 0 ? Math.min(100, Math.max(0, Math.floor(completed / total * 100))) : undefined
const phases = () => ({
  starting: t("Working"),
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
  retrying: t("Retrying"),
  compacting: t("Compacting conversation"),
})
const substatuses = () => ({
  starting: "",
  model_queued: t("Awaiting model availability"),
  preparing_model: t("Planning device execution"),
  compiling: t("Building kernels for this device (one-time, usually under 1 min)"),
  queued: t("Awaiting execution"),
  optimizing: t("Optimizing kernels for this device"),
  initializing: t("Preparing execution graph"),
  loading: t("Importing weights"),
  finalizing: t("Preparing model for inference"),
  preparing: t("Preparing conversation"),
  prefill: "",
  retrying: "",
  compacting: t("Summarizing earlier messages to make room"),
})
type Activity = keyof ReturnType<typeof phases>

/** How long the engine may hold a request before the status says it is still waiting and how to cancel. */
const LONG_WAIT_MS = 60_000
const stages = {
  queued: "model_queued",
  preparing: "preparing_model",
  compiling: "compiling",
  optimizing: "optimizing",
  initializing: "initializing",
  loading_weights: "loading",
  finalizing: "finalizing",
} as const

/** What the running turn is waiting on, if anything: streaming text, thinking or running a tool shows in the transcript instead. */
export const turnActivity = (live: LiveState, now: number): Activity | undefined => {
  if (live.compacting) return "compacting"
  if (Option.exists(live.retryAt, (at) => at > now)) return "retrying"
  if (Option.isNone(live.stepId)) return "starting"
  return Option.match(live.phase, {
    onNone: () => "starting",
    onSome: ({ phase }) => {
      switch (phase._tag) {
        case "queued":
        case "preparing":
        case "prefill":
          return phase._tag
        case "model_loading":
          return stages[phase.stage]
        case "generating":
          return undefined
      }
    },
  })
}

/** The time now, updated every second while a component uses it. */
export const useNow = () => {
  const clock = useAtomValue(tick)
  return Result.isSuccess(clock) ? clock.value : Date.now()
}

export function TurnStatus({ live, started }: { live: LiveState; started: number }) {
  return <TurnActivityStatus live={live} now={useNow()} started={started} />
}

export function TurnActivityStatus({ live, now, started }: { live: LiveState; now: number; started: number }) {
  const activity = turnActivity(live, now)
  // When the current activity began, so a request the engine holds for long says it is still waiting.
  const since = useRef<{ readonly activity: Activity | undefined; readonly at: number }>({ activity, at: now })
  if (since.current.activity !== activity) since.current = { activity, at: now }
  if (!activity) return null
  const current = live.phase
  const reported = Option.getOrUndefined(Option.flatMap(current, (p) => p.progress))
  const load = reported?._tag === "model_loading" ? reported.details : undefined
  const measures: string[] = []
  let progress: number | undefined
  let progressText: string | undefined
  if (activity === "retrying") {
    measures.push(t("in {seconds} s", { seconds: Math.max(1, Math.ceil((Option.getOrElse(live.retryAt, () => now) - now) / 1000)) }))
  } else if (activity === "optimizing" && load?.kind === "tuning") {
    measures.push(t("{count} tested", { count: count(load.measured_configurations) }))
  } else if (activity === "loading" && load?.kind === "weights") {
    progress = percent(load.completed_bytes, load.total_bytes)
    if (progress !== undefined) progressText = bytes(load.completed_bytes) + " / " + bytes(load.total_bytes) + " GB"
  } else if ((activity === "prefill" || activity === "compacting") && reported?._tag === "prefill") {
    progress = percent(reported.completedTokens, reported.totalTokens)
    if (progress !== undefined) progressText = t("{completed} / {total} tokens", { completed: count(reported.completedTokens), total: count(reported.totalTokens) })
    measures.push(t("{count} cached", { count: count(reported.cachedTokens) }))
  }
  const phase = phases()[activity]
  const substatus = activity === "queued" && now - since.current.at > LONG_WAIT_MS
    ? t("Still waiting for the model. Stop cancels this request.")
    : substatuses()[activity]
  const elapsed = duration(now - started)
  return <div role="status" aria-label={phase} className="chat-status-line">
    <span className="chat-status-title chat-status-shimmer">{phase}</span>
    {substatus && <span>{substatus}</span>}
    {progress !== undefined && <span className="chat-status-progress">
      <span role="progressbar" aria-label={phase} aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}>{progress}%</span>
      <span>{progressText}</span>
    </span>}
    {measures.map(text => <span key={text}>{text}</span>)}
    <span role="timer" aria-live="off">{elapsed}</span>
  </div>
}
