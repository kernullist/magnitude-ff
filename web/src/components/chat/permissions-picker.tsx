import { useState } from "react"
import { Popover } from "@base-ui/react/popover"
import type { AgentMode } from "@magnitudedev/sdk"
import { t } from "@magnitudedev/client-common"
import { ChatCircleIcon, CheckIcon, EyeIcon, ShieldIcon } from "@phosphor-icons/react"
import { ActionTooltip } from "../ui/tooltip"

const permissions = () => ({
  chat: {
    label: t("Chat only"),
    icon: ChatCircleIcon,
    description: t("Talk without tools. The model can’t open files or run commands on this computer."),
  },
  full: {
    label: t("Full access"),
    icon: ShieldIcon,
    description: t("Read and change files in any folder and run shell commands."),
  },
  read_only: {
    label: t("Read only"),
    icon: EyeIcon,
    description: t("Read and search files in any folder. No file changes or shell commands."),
  },
} satisfies Record<AgentMode, { label: string; icon: typeof ShieldIcon; description: string }>)

const MODES = ["chat", "read_only", "full"] as const

export const permissionOptions = () => {
  const named = permissions()
  return MODES.map(value => ({ value, label: named[value].label }))
}

export function PermissionsPicker({ mode, disabled, onChange }: {
  mode: AgentMode
  disabled: boolean
  onChange: (next: AgentMode) => void
}) {
  const [open, setOpen] = useState(false)
  const named = permissions()
  const { icon: Icon, label } = named[mode]
  return <Popover.Root open={open} onOpenChange={setOpen}>
    <ActionTooltip label={t("Change permissions")} disabled={open} trigger={
      <Popover.Trigger disabled={disabled} aria-label={t("Change permissions: {mode}", { mode: label })} className="chat-permissions">
        <Icon size={14} className="mx-px" /><span>{label}</span>
      </Popover.Trigger>
    } />
    <Popover.Portal>
      <Popover.Positioner side="top" align="start" sideOffset={7} className="isolate z-50">
        <Popover.Popup className="chat-popover w-80 max-w-[var(--available-width)]" aria-label={t("Agent permissions")}>
          <div className="chat-popover-list">
            {MODES.map((key) => {
              const option = named[key]
              return <button key={key} type="button" aria-pressed={mode === key} disabled={disabled}
                onClick={() => {
                  if (mode !== key) onChange(key)
                  setOpen(false)
                }}>
                <span className="chat-popover-row w-full font-medium">
                  <option.icon size={14} className="mx-px" />{option.label}
                  {mode === key && <CheckIcon className="ml-auto" size={15} weight="bold" />}
                </span>
                <span className="pl-6 text-xs leading-[1.45] text-slate-600 dark:text-slate-300">{option.description}</span>
              </button>
            })}
          </div>
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>
}
