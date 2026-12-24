import type { DrafterNotUsable, ModelAcquisitionFailure, ModelLocationKind, ModelVersionNotRunnable, UnsupportedReason } from "@magnitudedev/sdk"
import { getLanguage, t } from "../i18n"
import { formatMemorySize, formatStorageSize } from "../utils/format-bytes"
import { huggingFaceAccessMessage } from "../hugging-face/account"

export const modelDownloadFailureMessage = (failure: ModelAcquisitionFailure): string => {
  switch (failure._tag) {
    case "Interrupted": return t("The download was interrupted. Try again to continue.")
    case "InsufficientDiskSpace":
      return t("Not enough disk space. Free at least {size} and try again.", { size: formatStorageSize(
        Math.max(0, failure.requiredBytes - failure.availableBytes),
      ) })
    case "SourceUnavailable": return t("This model is not available from its source.")
    case "HuggingFaceAccessRequired": return huggingFaceAccessMessage(failure.access)
    case "SourceAccessRefused": return failure.message
    case "NetworkUnavailable":
      return t("Couldn’t reach the model source. Check your connection and try again.")
    case "ProxyAuthenticationRequired":
      return t("Proxy authentication required. Check your system proxy credentials or HTTP_PROXY / HTTPS_PROXY settings, then try again.")
    case "CorruptDownload": return t("The downloaded file couldn’t be verified. Try the download again.")
    case "LocalStorageFailure":
      return t("Magnitude couldn’t write the model to disk. Check disk access and try again.")
    case "Internal": return failure.message
  }
}

/** What users read for one reason the engine can't run a model; `detail` stays developer text. */
export const unsupportedReasonMessage = (reason: UnsupportedReason): string => {
  switch (reason._tag) {
    case "Architecture": return t("No kernels for the {architecture} architecture", { architecture: reason.architecture })
    case "WeightTypes":
      return t("Uses {types} weights, which Magnitude doesn't support yet", { types: joinWithAnd(reason.types.map(({ ggmlType }) => ggmlType)) })
    case "RopeScaling": return t("Uses rope frequency scaling, which Magnitude doesn't support yet")
    case "UnrecognizedTensor": return t("Has parts Magnitude doesn't recognize ({part})", { part: reason.name })
    case "UnrecognizedMetadata": return t("Has parts Magnitude doesn't recognize ({part})", { part: reason.key })
    case "MissingMetadata": return t("Is missing a setting Magnitude needs ({setting})", { setting: reason.key })
    case "Tokenizer": return t("Uses a tokenizer Magnitude doesn't support")
    case "ChatTemplate": return t("Its chat template can't be read")
    case "TiedOutputHead": return t("Uses a tied output layer, which Magnitude doesn't support yet")
    case "DraftArchitecture": return t("Drafting with a separate {architecture} file isn't supported yet", { architecture: reason.architecture })
    case "TargetMismatch": return t("Its drafter wasn't built for this model")
    case "KernelDomain":
    case "Backend": return t("Its format or layer sizes aren't supported on this {device}", { device: backendDevice(reason.backend) })
    case "Unreadable": return t("Magnitude can't read this file")
    case "UnsupportedFormat": return t("Stored in a format Magnitude can't read yet")
    case "Unknown": return reason.detail.trim() === "" ? t("Magnitude can't run this model") : t("Magnitude can't run this model ({detail})", { detail: reason.detail.trim() })
  }
}

/** The device a backend reason names: the CPU, a GPU, or the computer when the engine names no backend. */
const backendDevice = (backend: string): string => {
  switch (backend.toLowerCase()) {
    case "cpu": return "CPU"
    case "metal":
    case "cuda":
    case "vulkan": return "GPU"
    default: return t("computer")
  }
}

/**
 * Identical reasons collapsed to one; unrecognized parts collapse by kind, counting each distinct part once however
 * many verdicts name it.
 */
export interface UnsupportedReasonGroup {
  readonly reason: UnsupportedReason
  readonly count: number
}

const unrecognizedPart = (reason: UnsupportedReason): string | undefined =>
  reason._tag === "UnrecognizedTensor" ? reason.name : reason._tag === "UnrecognizedMetadata" ? reason.key : undefined

/** The engine's reasons collapsed into groups, in the order each first appears. */
export const unsupportedReasonGroups = (reasons: ReadonlyArray<UnsupportedReason>): ReadonlyArray<UnsupportedReasonGroup> => {
  const groups = new Map<string, { readonly reason: UnsupportedReason; readonly parts: Set<string> }>()
  for (const reason of reasons) {
    const part = unrecognizedPart(reason)
    const key = part === undefined ? unsupportedReasonMessage(reason) : reason._tag
    const group = groups.get(key) ?? { reason, parts: new Set<string>() }
    group.parts.add(part ?? key)
    groups.set(key, group)
  }
  return [...groups.values()].map(({ reason, parts }) => ({ reason, count: parts.size }))
}

/** One group's reason: "Has parts Magnitude doesn't recognize (60 tensors)" for many unrecognized parts. */
export const unsupportedReasonGroupMessage = ({ reason, count }: UnsupportedReasonGroup): string => {
  if (count > 1 && reason._tag === "UnrecognizedTensor") return t("Has parts Magnitude doesn't recognize ({count} tensors)", { count })
  if (count > 1 && reason._tag === "UnrecognizedMetadata") return t("Has parts Magnitude doesn't recognize ({count} metadata keys)", { count })
  return unsupportedReasonMessage(reason)
}

/** Every distinct user-facing reason, in the engine's order, with identical reasons said once. */
export const unsupportedReasonMessages = (reasons: ReadonlyArray<UnsupportedReason>): ReadonlyArray<string> =>
  unsupportedReasonGroups(reasons).map(unsupportedReasonGroupMessage)

/** Why a Hugging Face search result can't be added: the architecture Magnitude doesn't run yet, or model files it can't read. */
export const searchResultUnsupportedMessage = (reasons: ReadonlyArray<UnsupportedReason>): string => {
  const architecture = reasons.find((reason) => reason._tag === "Architecture")
  if (architecture?._tag === "Architecture") return t("Magnitude doesn't run {architecture} yet", { architecture: architecture.architecture })
  if (reasons.some((reason) => reason._tag === "Unreadable")) return t("Magnitude can't read this repository's model files")
  return unsupportedReasonMessages(reasons).join(". ")
}

/** The label on a search result whose files need access granted on Hugging Face. */
export const GATED_SEARCH_RESULT_LABEL = "Requires access on Hugging Face"

/** Why a drafter was refused for a model, in the client's words for the engine's reasons. */
export const drafterNotUsableMessage = ({ reasons }: Pick<DrafterNotUsable, "reasons">): string =>
  reasons.length === 0
    ? t("This drafter can't be used with this model.")
    : t("This drafter can't be used with this model: {reasons}.", { reasons: unsupportedReasonMessages(reasons).join("; ") })

/** Why a version was refused before anything downloaded. */
export const modelVersionNotRunnableMessage = ({ version, verdict }: Pick<ModelVersionNotRunnable, "version" | "verdict">): string =>
  verdict._tag === "Unsupported"
    ? t("Magnitude can't run {version}: {reasons}.", { version, reasons: unsupportedReasonMessages(verdict.reasons).join("; ") })
    : t("{version} needs {size} more memory than this computer can provide.", { version, size: formatMemorySize(verdict.deficitBytes, { rounding: "up" }) })

const joinWithAnd = (values: ReadonlyArray<string>): string =>
  new Intl.ListFormat(getLanguage() === "ko" ? "ko" : "en-US", { type: "conjunction" }).format(values)

/** Why a model location reads "Can’t read", and what the user can do about it. */
export const unreadableModelLocationMessage = (kind: ModelLocationKind): string =>
  kind === "Ollama"
    ? t("Magnitude doesn’t have permission to read this folder. A system Ollama service keeps its models in a folder that belongs to the ollama user: give your account read access to it, or set OLLAMA_MODELS to a folder you can read (Magnitude also scans the default folders).")
    : t("Magnitude doesn’t have permission to read this folder. Give your account read access to it.")
