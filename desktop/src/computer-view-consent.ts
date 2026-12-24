import type { MessageBoxOptions, MessageBoxReturnValue } from "electron"
import { Effect } from "effect"
import type { OwnerReply } from "@magnitudedev/acn-protocol"
import { t } from "@magnitudedev/client-common/i18n"

/** What the person at this computer is asked. Refusing is the default, and what closing the question means. */
export const computerViewQuestion = (): MessageBoxOptions => ({
  type: "question",
  title: "Magnitude",
  message: t("Let this response look at your open windows?"),
  detail: [
    t("The model can list your open windows and read the text in them, web pages and terminals included, for this one response. It cannot click, type or change anything."),
    t("Password managers and password fields are left out, but close anything else you want to keep private. What it reads stays on this computer and is not saved, but its answer may repeat it in this chat."),
  ].join("\n\n"),
  buttons: [t("Don’t allow"), t("Allow")],
  defaultId: 0,
  cancelId: 0,
  noLink: true,
})
const ALLOW = 1

export interface ComputerViewConsent {
  /** Asks, and answers `Done` only when the person chose to allow it. */
  readonly ask: (requestId: string) => Effect.Effect<OwnerReply>
  /** Closes a question whose response ended; its answer is then a refusal. */
  readonly withdraw: (requestId: string) => Effect.Effect<void>
}

/** Electron main's own question, which no web page can answer. */
export const makeComputerViewConsent = (
  show: (options: MessageBoxOptions) => Promise<Pick<MessageBoxReturnValue, "response">>
): ComputerViewConsent => {
  const open = new Map<string, AbortController>()
  return {
    ask: (requestId) => Effect.suspend(() => {
      const closing = new AbortController()
      open.set(requestId, closing)
      return Effect.tryPromise(() => show({ ...computerViewQuestion(), signal: closing.signal })).pipe(
        Effect.map(({ response }): OwnerReply => response === ALLOW && !closing.signal.aborted ? { _tag: "Done" } : { _tag: "Declined" }),
        Effect.catchAll(() => Effect.succeed<OwnerReply>({ _tag: "Failed", message: "Magnitude couldn’t ask for permission." })),
        // The service that asked is gone, so nobody is left to hear the answer.
        Effect.onInterrupt(() => Effect.sync(() => closing.abort())),
        Effect.ensuring(Effect.sync(() => open.delete(requestId))),
      )
    }),
    withdraw: (requestId) => Effect.sync(() => open.get(requestId)?.abort()),
  }
}
