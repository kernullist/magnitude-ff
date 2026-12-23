import { spawn } from "node:child_process"
import { join } from "node:path"
import { Effect, Option } from "effect"

// The end of a terminal's text. The controller reads text from its start and stops at a limit, so in a terminal with
// any history it never reaches what was printed last, which is what one looks at a terminal for. Windows PowerShell,
// part of every Windows, reads the same accessibility text from its end.

const LINES = 400
const LIMIT = "10 seconds"

// Prints nothing unless exactly one window is meant. It has no double quotes, which a command line would have to escape.
const script = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$element = [Windows.Automation.AutomationElement]
$scope = [Windows.Automation.TreeScope]
$condition = [Windows.Automation.PropertyCondition]
$owned = @([Windows.Automation.AutomationElement]::RootElement.FindAll($scope::Children, (New-Object $condition($element::ProcessIdProperty, [int]$env:MAGNITUDE_TERMINAL_PID))))
$named = @($owned | Where-Object { $_.Current.Name -eq $env:MAGNITUDE_TERMINAL_TITLE })
$window = if ($named.Count -eq 1) { $named[0] } elseif ($owned.Count -eq 1) { $owned[0] } else { exit 0 }
$more = 'all'
$texts = @()
foreach ($part in $window.FindAll($scope::Descendants, (New-Object $condition($element::IsTextPatternAvailableProperty, $true)))) {
  if ($part.Current.ClassName -eq 'TextBlock') { continue }
  $all = $part.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).DocumentRange
  $end = $all.Clone()
  $end.MoveEndpointByRange('Start', $all, 'End')
  if ($end.MoveEndpointByUnit('Start', 'Line', -${LINES}) -le -${LINES}) { $more = 'more' }
  $texts += $end.GetText(200000)
}
if ($texts.Count -eq 0) { exit 0 }
[Console]::Out.WriteLine($more)
foreach ($text in $texts) { [Console]::Out.WriteLine($text) }
`

export interface TerminalText {
  readonly text: string
  /** Whether there was more before it. */
  readonly incomplete: boolean
}

/** The last lines of a terminal window's text; none when they could not be read that way. */
export const terminalText = (pid: number, title: string): Effect.Effect<Option.Option<TerminalText>> =>
  // Windows ends a title at its first NUL, and an environment cannot hold one.
  title.includes("\0") ? Effect.succeed(Option.none()) : Effect.async<Option.Option<TerminalText>>((resume) => {
    const child = spawn(
      join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      ["-NoProfile", "-NonInteractive", "-Command", script],
      {
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
        env: { ...process.env, MAGNITUDE_TERMINAL_PID: String(pid), MAGNITUDE_TERMINAL_TITLE: title },
      },
    )
    const output: Buffer[] = []
    child.stdout.on("data", (bytes: Buffer) => output.push(bytes))
    child.once("error", () => resume(Effect.succeed(Option.none())))
    child.once("close", (code) => {
      const [, more, text = ""] = /^(more|all)\r?\n([^]*)$/.exec(Buffer.concat(output).toString("utf8")) ?? []
      resume(Effect.succeed(code === 0 && text.trim() !== "" ? Option.some({ text, incomplete: more === "more" }) : Option.none()))
    })
    return Effect.sync(() => { child.kill() })
  }).pipe(Effect.timeoutTo({ duration: LIMIT, onTimeout: Option.none<TerminalText>, onSuccess: (text) => text }))
