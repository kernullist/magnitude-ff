import { useEffect, useState } from "react"
import { Option } from "effect"
import { Result, useAtomSet, useAtomValue } from "@effect-atom/atom-react"
import type { ChatAssistantMessage, ComputerViewState } from "@magnitudedev/sdk"
import { formatStorageSize, useAgentClient } from "@magnitudedev/client-common"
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
        Downloading window reader {percent}%
      </span>
    )
  }
  const ready = state._tag === "ready"
  const label = !toolsSupported
    ? "This model can’t look at your windows"
    : on
    ? "This message may look at your windows"
    : "Let this message look at your windows"
  return (
    <>
      <ActionTooltip
        label={label}
        trigger={
          <button
            type="button"
            aria-label="Look at my windows"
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
          title="Download the window reader?"
          description={
            <>
              To look at your windows, Magnitude uses the {state.package.name} {state.package.version} by {state.package.publisher}.
              It downloads {formatStorageSize(state.package.bytes)} from GitHub, checks the file, and runs it only on this computer while a
              response looks at your windows. The program is not signed, so Windows may refuse to run it.{" "}
              <a href="https://github.com/NVIDIA/NOCA" target="_blank" rel="noreferrer noopener" className="underline">About NOCA</a>
            </>
          }
          confirmLabel="Download"
          onConfirm={install}
        />
      )}
    </>
  )
}

/** The looks a response took at the computer, in order, each with what came of it. */
export function ToolSteps({ response }: { response: ChatAssistantMessage }) {
  const steps = response.content.flatMap((part) => part._tag === "tool" ? [part] : [])
  if (steps.length === 0) return null
  const ended = Option.isSome(response.end)
  return (
    <ul aria-label="What this response looked at" className="mb-3 space-y-1 text-xs text-slate-500 dark:text-slate-400">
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
                onNone: () => running ? "Looking at your windows" : "Stopped",
                onSome: (outcome) => outcome._tag === "succeeded" ? outcome.summary : outcome.message,
              })}
            </span>
          </li>
        )
      })}
    </ul>
  )
}
