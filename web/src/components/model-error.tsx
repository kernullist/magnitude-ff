import { Option } from "effect"
import type { ModelAcquisitionFailure, ModelInstanceFailure, ModelFailure } from "@magnitudedev/sdk"
import { memoryShortageGeneralTitle, describeMemoryShortage, formatStorageSize, memoryShortageTitle, type LocalModelCommandFailure, serviceText, t } from "@magnitudedev/client-common"
import { ErrorNotice, type NoticeContent } from "./error-notice"
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip"
import { WarningCircleIcon } from "@phosphor-icons/react"
import type { ReactNode } from "react"

export const modelLoadNotice = (failure: ModelInstanceFailure): NoticeContent => {
  if ("_tag" in failure) return { title: memoryShortageTitle(failure.shortage), description: describeMemoryShortage(failure.shortage) }
  return failure.retryable
    ? { title: t("This model couldn’t start"), description: t("Try loading it again. If it still won’t start, choose another model.") }
    : { title: t("This model couldn’t start"), description: t("It can’t run on this computer with this version of Magnitude. Choose another model.") }
}

export function ModelLoadNotice({ failure, actions }: { failure: ModelInstanceFailure; actions?: ReactNode }) {
  return <ErrorNotice {...modelLoadNotice(failure)} actions={actions} />
}

/** A compact amber marker for a row whose last load failed; hovering explains the failure without displacing the row's neighbours. */
export function ModelLoadFailureIndicator({ failure }: { failure: ModelInstanceFailure }) {
  const notice = modelLoadNotice(failure)
  return <Tooltip>
    <TooltipTrigger render={<span role="img" aria-label={notice.title} className="inline-flex shrink-0 text-orange-500 dark:text-orange-400" />}>
      <WarningCircleIcon aria-hidden="true" weight="fill" className="size-4" />
    </TooltipTrigger>
    <TooltipContent side="top" sideOffset={6} className="max-w-sm flex-col items-start gap-1 border border-slate-300 bg-white px-3 py-2.5 text-left text-slate-900 shadow-md dark:border-slate-600 dark:bg-slate-750 dark:text-slate-100">
      <span className="text-[12px] font-semibold leading-4">{notice.title}</span>
      {notice.description && <span className="text-xs text-slate-600 dark:text-slate-400">{notice.description}</span>}
    </TooltipContent>
  </Tooltip>
}

export const downloadNotice = (failure: ModelAcquisitionFailure): NoticeContent => {
  switch (failure._tag) {
    case "Interrupted": return { title: t("Download interrupted"), description: t("Try the download again. Saved progress will be reused where possible.") }
    case "InsufficientDiskSpace": return { title: t("Not enough disk space"), description: t("Free up {size} on the drive where your models are stored, then try again.", { size: formatStorageSize(Math.max(0, failure.requiredBytes - failure.availableBytes)) }) }
    case "SourceUnavailable": return { title: t("This download is unavailable"), description: t("The model source no longer provides the required files. Choose another model.") }
    case "NetworkUnavailable": return { title: t("Can’t reach the model source"), description: t("Check your internet connection, then try the download again.") }
    case "ProxyAuthenticationRequired": return { title: t("Proxy authentication required"), description: t("Your network proxy rejected the download. Check your system proxy credentials or HTTP_PROXY / HTTPS_PROXY settings, then try again.") }
    case "LocalStorageFailure": return { title: t("Couldn’t save the model"), description: t("Check that your model folder is writable and its drive is connected, then try again.") }
    case "CorruptDownload": return { title: t("The download couldn’t be verified"), description: t("Try downloading the model again.") }
    case "Internal": return { title: t("The download couldn’t finish"), description: t("Try the download again.") }
    case "HuggingFaceAccessRequired": return failure.access === "SignIn"
      ? { title: t("Sign in to Hugging Face to use this model"), description: t("This model is gated. Sign in under Settings → General → Hugging Face, then try the download again.") }
      : { title: t("Accept this model’s terms on Hugging Face"), description: t("Accept its terms on the model’s Hugging Face page, then try the download again. Some models also need the author’s approval.") }
    case "SourceAccessRefused": return { title: t("This model isn’t available"), description: serviceText(failure.message) }
  }
}

export const modelRemovalNotice = (failure: ModelFailure): NoticeContent => {
  switch (failure.code) {
    case "model_removal_retained_external": return { title: t("This model is managed outside Magnitude"), description: t("Another app manages its files, so Magnitude doesn’t delete them. Hide it from Magnitude instead.") }
    case "model_removal_retained_shared": return { title: t("These model files are shared"), description: t("Another model uses these files, so they have not been removed.") }
    default: return { title: t("Couldn’t remove the model"), description: t("The files may still be on disk. Check that the model folder is accessible before trying again.") }
  }
}

export const modelCommandNotice = (failure: LocalModelCommandFailure): NoticeContent => {
  if (failure.operation === "load" && Option.isSome(failure.rejection)) {
    switch (failure.rejection.value.code) {
      case "model_instance_stopped": return {
        severity: "info", title: t("Loading was stopped"), description: t("Load the model again when you’re ready."),
      }
      case "model_does_not_fit": return {
        title: t("This model doesn’t fit this computer"), description: t("It needs more memory than this computer can provide. Choose a smaller model."),
      }
      case "prices_pending": return {
        title: t("Still measuring this computer"), description: t("Wait for measurement to finish, then try loading it again."),
      }
      case "model_busy": return {
        title: t("This model is busy"), description: t("Wait a moment for the current change to finish, then try again."),
      }
    }
  }
  if (Option.isSome(failure.rejection) && failure.rejection.value.code === "memory_shortage") return {
    title: memoryShortageGeneralTitle(), description: t("Quit apps you aren’t using, or choose a smaller model."),
  }
  if (failure.operation === "load" && Option.isSome(failure.rejection) && !failure.rejection.value.retryable) return {
    title: t("This model couldn’t load"), description: t("It can’t run on this computer with this version of Magnitude. Choose another model."),
  }
  switch (failure.operation) {
    case "load": return { title: t("This model couldn’t load"), description: t("Try loading it again, or choose another model.") }
    case "install": return { title: t("The download couldn’t start"), description: t("Check your connection and available disk space, then try again.") }
    case "cancel": return { title: t("Couldn’t cancel the download"), description: t("The download may still be running. Check its progress before trying again.") }
    case "dismiss": return { title: t("Couldn’t dismiss the download error"), description: t("The previous download error is still available.") }
    case "remove": return modelRemovalNotice(Option.getOrElse(failure.rejection, () => ({ code: "unknown", message: "", retryable: true })))
    case "drafter": return { title: t("The drafter wasn’t changed"), description: t("The model keeps its previous drafter. Check your connection, then try again.") }
    case "context": return { title: t("The context window wasn’t changed"), description: t("The model keeps its previous context window. Try again.") }
    case "hide": return { title: t("Couldn’t hide this model"), description: t("It is still listed. Try again.") }
    case "unhide": return { title: t("Couldn’t show this model again"), description: t("It is still hidden. Try again.") }
  }
}
