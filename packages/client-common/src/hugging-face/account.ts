import { t } from "../i18n"
import type { HuggingFaceAccess, HuggingFaceAccount, HuggingFaceSignedOutReason } from "@magnitudedev/sdk"

/** What a gated repository needs, in the words every client shows. */
export const huggingFaceAccessMessage = (access: HuggingFaceAccess): string =>
  access === "SignIn"
    ? t("Sign in to Hugging Face to use this model.")
    : t("Accept this model's terms on Hugging Face, then try again. Some models also need the author's approval.")

/** Why the last sign-in didn't finish or the account was signed out. */
export const huggingFaceSignedOutMessage = (reason: HuggingFaceSignedOutReason): string => {
  switch (reason) {
    case "Denied": return t("Sign-in was declined on Hugging Face.")
    case "Expired": return t("The sign-in wasn’t finished in time. Try again.")
    case "Failed": return t("Magnitude couldn’t sign in to Hugging Face. Try again.")
    case "SessionExpired": return t("Your Hugging Face sign-in expired. Sign in again.")
  }
}

/** One line for the account: who is signed in, a sign-in in progress, or why it is signed out. */
export const huggingFaceAccountSummary = (account: HuggingFaceAccount): string => {
  switch (account._tag) {
    case "SignedIn": return t("Signed in as {name}", { name: account.username })
    case "SigningIn": return account.method === "Browser" ? t("Waiting for the browser…") : t("Waiting for the code to be entered…")
    case "SignedOut": return account.reason._tag === "Some"
      ? huggingFaceSignedOutMessage(account.reason.value)
      : t("Not signed in. Sign in for gated models, private repositories and higher download limits.")
  }
}
