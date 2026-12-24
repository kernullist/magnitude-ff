import { useEffect, useState } from "react"
import { Option } from "effect"
import { Result, useAtomSet, useAtomValue } from "@effect-atom/atom-react"
import type { ChatAssistantMessage, ComputerViewState } from "@magnitudedev/sdk"
import { formatStorageSize, serviceText, t, useAgentClient } from "@magnitudedev/client-common"
import { CircleNotchIcon, MonitorIcon, WarningCircleIcon } from "@phosphor-icons/react"
import { useRemoteAccess } from "../../remote-access"
import { ConfirmDialog } from "../confirm-dialog"
import { ActionTooltip } from "../ui/tooltip"

/**
 * Lets the next message's response look at the windows on this computer. It covers one message, so
 * it is off again once that is sent. It is not offered on another device, nor where it can't work.
 */
export function ComputerViewToggle(props: { on: boolean; onChange: (on: boolean) => void; toolsSupported: boolean }) {
  return useRemoteAccess().remote ? null : <LocalComputerViewToggle {...props} />
}

function LocalComputerViewToggle(props: { on: boolean; onChange: (on: boolean) => void; toolsSupported: boolean }) {
  const client = useAgentClient()
  const state = useAtomValue(client.Computer.GetComputerView({})).result
  const install = useAtomSet(client.Computer.InstallComputerView)
  const { on, onChange } = props
  // What can no longer be done is turned off, since the button that would turn it off may be gone.
  const possible = Result.isSuccess(state) && state.value._tag === "ready"
  useEffect(() => { if (on && !possible) onChange(false) }, [on, possible, onChange])
  return Result.isSuccess(state)
    ? <ComputerViewControl {...props} state={state.value} install={() => install({})} />
    : null
}

export function ComputerViewControl({ on, onChange, toolsSupported, state, install }: {
  on: boolean
  onChange: (on: boolean) => void
  toolsSupported: boolean
  state: ComputerViewState
  install: () => void
}) {
  const [asking, setAsking] = useState(false)
  if (state._tag === "unavailable") return null
  if (state._tag === "installing") {
    const percent = Math.min(99, Math.floor(state.completedBytes / state.package.bytes * 100))
    return (
      <span role="status" className="flex items-center gap-1.5 px-2 text-xs tabular-nums text-slate-500 dark:text-slate-400">
        <CircleNotchIcon aria-hidden="true" className="size-3.5 motion-safe:animate-spin" />
        {t("Downloading window reader {percent}%", { percent })}
      </span>
    )
  }
  const ready = state._tag === "ready"
  const label = !toolsSupported
    ? t("This model can’t look at your windows")
    : on
    ? t("This message may look at your windows")
    : t("Let this message look at your windows")
  return (
    <>
      <ActionTooltip
        label={label}
        trigger={
          <button
            type="button"
            aria-label={t("Look at my windows")}
            aria-pressed={on}
            disabled={!toolsSupported && !on}
            onClick={() => on ? onChange(false) : ready ? onChange(true) : setAsking(true)}
            className={`chat-composer-icon disabled:opacity-40 ${on ? "bg-blue-100 text-blue-700 dark:bg-blue-900 dark:text-blue-200" : ""}`}
          >
            <MonitorIcon weight={on ? "fill" : "regular"} />
          </button>
        }
      />
      {!ready && Option.isSome(state.failure) && (
        <span role="alert" className="px-1 text-xs text-red-600 dark:text-red-400">{state.failure.value}</span>
      )}
      {!ready && (
        <ConfirmDialog
          open={asking}
          onOpenChange={setAsking}
          title={t("Download the window reader?")}
          description={
            <>
              {t("To look at your windows, Magnitude uses the {name} {version} by {publisher}. It downloads {size} from GitHub, checks the file, and runs it only on this computer while a response looks at your windows. The program is not signed, so Windows may refuse to run it.", {
                name: state.package.name,
                version: state.package.version,
                publisher: state.package.publisher,
                size: formatStorageSize(state.package.bytes),
              })}{" "}
              <a href="https://github.com/NVIDIA/NOCA" target="_blank" rel="noreferrer noopener" className="underline">{t("About NOCA")}</a>
            </>
          }
          confirmLabel={t("Download")}
          onConfirm={install}
        />
      )}
    </>
  )
}

/** What a look found, which the service writes in English and the chat keeps; what isn't one of its known forms is shown as it is. */
const summaryText = (summary: string): string => {
  if (/^Listed 1 window$/.test(summary)) return t("Listed 1 window")
  const listed = /^Listed (\d+) windows$/.exec(summary)
  if (listed) return t("Listed {count} windows", { count: listed[1]! })
  const one = /^Read 1 element of a (.+) window$/.exec(summary)
  if (one) return t("Read 1 element of a {program} window", { program: one[1]! })
  const read = /^Read (\d+) elements of a (.+) window$/.exec(summary)
  if (read) return t("Read {count} elements of a {program} window", { count: read[1]!, program: read[2]! })
  return summary
}

/** The looks a response took at the computer, in order, each with what came of it. */
export function ToolSteps({ response }: { response: ChatAssistantMessage }) {
  const steps = response.content.flatMap((part) => part._tag === "tool" ? [part] : [])
  if (steps.length === 0) return null
  const ended = Option.isSome(response.end)
  return (
    <ul aria-label={t("What this response looked at")} className="mb-3 space-y-1 text-xs text-slate-500 dark:text-slate-400">
      {steps.map((step) => {
        const failed = Option.exists(step.outcome, (outcome) => outcome._tag === "failed")
        const running = Option.isNone(step.outcome) && !ended
        return (
          <li key={step.callId} className="flex items-start gap-1.5">
            {running
              ? <CircleNotchIcon aria-hidden="true" className="mt-px size-3.5 shrink-0 motion-safe:animate-spin" />
              : failed
              ? <WarningCircleIcon aria-hidden="true" className="mt-px size-3.5 shrink-0" />
              : <MonitorIcon aria-hidden="true" className="mt-px size-3.5 shrink-0" />}
            <span className="break-words">
              {Option.match(step.outcome, {
                onNone: () => running ? t("Looking at your windows") : t("Stopped"),
                onSome: (outcome) => outcome._tag === "succeeded" ? summaryText(outcome.summary) : serviceText(outcome.message),
              })}
            </span>
          </li>
        )
      })}
    </ul>
  )
}
