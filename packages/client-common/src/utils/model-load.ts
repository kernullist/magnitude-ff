import type {
  LocalInferenceHardware,
  LocalModelAcquisitionState,
  MemoryShortage,
  ModelInstanceAllocation,
  ModelInstanceFailure,
  ModelLoadDevice,
  ModelLoadPlan,
  ModelLoadStage,
  ModelOptimizationProgress,
  ModelResidency,
} from "@magnitudedev/sdk"
import { Option } from "effect"
import { engineFailureSentence } from "@magnitudedev/sdk"
import { serviceText, t, type Message } from "../i18n"
import { formatMemorySize } from "./format-bytes"

export const memoryShortageGeneralTitle = (): string => t("Not enough memory right now")

/** Title naming the memory domain that ran short when known. */
export const memoryShortageTitle = (shortage: MemoryShortage): string => {
  switch (shortage.domain) {
    case "gpu_memory": return t("Not enough GPU memory right now")
    case "system_memory": return t("Not enough system memory right now")
    case "storage": return t("Not enough storage right now")
    default: return memoryShortageGeneralTitle()
  }
}

/** What a memory shortage means for the user and what they can do about it. */
export const describeMemoryShortage = (shortage: MemoryShortage): string => {
  const required = formatMemorySize(shortage.requiredBytes, { rounding: "up" })
  const available = formatMemorySize(shortage.availableBytes)
  switch (shortage.domain) {
    case "gpu_memory":
      return t("This model needs {required} of GPU memory (VRAM) and {available} is available. Close other apps or services using the GPU, or choose a smaller model.", { required, available })
    case "system_memory":
      return t("This model needs {required} of system memory and {available} is available. Quit apps you aren’t using, or choose a smaller model.", { required, available })
    case "storage":
      return t("This model needs {required} of storage and {available} is available. Free up disk space, or choose a smaller model.", { required, available })
    default:
      return t("This model needs {required} and {available} is available. Quit apps you aren’t using, or choose a smaller model.", { required, available })
  }
}

/** The failure codes only loading a model can end in: its files, its fit, its memory or its worker's start. */
const LOAD_ONLY_FAILURES: ReadonlySet<string> = new Set([
  "model_load_failed", "invalid_model_package", "invalid_model_configuration", "unsupported_model", "integrity_failed",
  "model_does_not_fit", "insufficient_memory", "memory_observation_unavailable", "prices_pending", "worker_spawn_failed",
  "device_unavailable",
])

/**
 * What a model's failed state says happened, as its status names it. A failure only a load can end in couldn't load;
 * one a loaded model can also meet while answering (its engine exiting, the device lost) carries no phase, so it is
 * said without claiming one.
 */
export const modelFailureLabel = (failure: ModelInstanceFailure): string =>
  "_tag" in failure || LOAD_ONLY_FAILURES.has(failure.code) ? t("Couldn’t load") : t("Stopped unexpectedly")

/** A load failure in the user's terms: a shortage is described, anything else in a sentence from its code; the service's message is diagnostic text for reports. */
export const describeModelLoadFailure = (failure: ModelInstanceFailure): string =>
  "_tag" in failure
    ? `${memoryShortageTitle(failure.shortage)}. ${describeMemoryShortage(failure.shortage)}`
    : serviceText(engineFailureSentence(failure.code))

/** Whether the model was loaded and the machine running low on memory stopped it. */
export const modelStoppedForMemory = (residency: ModelResidency): boolean =>
  residency._tag === "Stopped" && residency.reason === "memory_pressure"

export const MODEL_STOPPED_FOR_MEMORY_MESSAGE =
  "Stopped because your computer ran low on memory"

export const MODEL_LOAD_STAGES = {
  queued: "Waiting",
  preparing: "Preparing",
  compiling: "Compiling",
  optimizing: "Optimizing",
  initializing: "Initializing",
  loading_weights: "Loading",
  finalizing: "Finalizing",
} as const satisfies Record<ModelLoadStage, Message>

/** One word for a load stage, where space is short (the tray, the CLI). */
export const formatModelLoadStage = (stage: ModelLoadStage): string => t(MODEL_LOAD_STAGES[stage])

/**
 * A load stage in full, naming the accelerator tuning is for when the hardware snapshot has it.
 * A CPU load has no accelerator.
 */
export const describeModelLoadStage = (
  stage: ModelLoadStage,
  plannedAllocation: Option.Option<ModelLoadPlan>,
  hardware: Option.Option<LocalInferenceHardware>,
): string => {
  switch (stage) {
    case "queued": return t("Waiting for memory…")
    case "preparing": return t("Preparing…")
    case "compiling": return t("Compiling kernels…")
    case "optimizing": return describeOptimizing(Option.map(plannedAllocation, (plan) => plan.device), hardware)
    case "initializing": return t("Loading kernels…")
    case "loading_weights": return t("Loading weights…")
    case "finalizing": return t("Finalizing…")
  }
}

const describeOptimizing = (
  device: Option.Option<ModelLoadDevice>,
  hardware: Option.Option<LocalInferenceHardware>,
): string => Option.match(
  Option.flatMap(device, (selected) => Option.flatMap(hardware, (snapshot) =>
    Option.fromNullable(snapshot.accelerators.find((accelerator) =>
      accelerator.executors.some(executor => executor.deviceId === selected.deviceId))))),
  {
    onNone: () => t("Optimizing…"),
    onSome: (accelerator) => t("Optimizing for {device}…", { device: accelerator.name }),
  },
)

/** Compiling or tuning's share done, or none while preparation is still counting the work. */
export const modelOptimizationFraction = (progress: ModelOptimizationProgress): Option.Option<number> =>
  (progress.stage === "compiling" || progress.stage === "tuning") && progress.total > 0
    ? Option.some(Math.min(1, progress.completed / progress.total))
    : Option.none()

/** Post-download optimization in full, naming the accelerator it tunes for when known. */
export const describeModelOptimization = (
  progress: ModelOptimizationProgress,
  hardware: Option.Option<LocalInferenceHardware>,
): string => progress.stage === "preparing"
  ? t("Preparing to optimize…")
  : progress.stage === "compiling"
  ? t("Compiling kernels…")
  : describeOptimizing(progress.device, hardware)

/** Post-download optimization that has not finished and waits for the device a loaded model holds. */
export const MODEL_OPTIMIZATION_PENDING = "Optimization pending"

export const MODEL_OPTIMIZATION_PENDING_DETAIL = "One-time setup for this device runs when no model is loaded."

/** Whether a model's optimization is pending while nothing of the model itself runs: a running model shows its own state. */
export const modelOptimizationPendingIdle = (acquisition: LocalModelAcquisitionState): boolean =>
  acquisition._tag === "OptimizationPending" && !modelResidencyActive(acquisition.residencyState)

/** Whether a model is requested, loading, ready or stopping. */
export const modelResidencyActive = (residency: ModelResidency): boolean =>
  residency._tag === "Requested" || residency._tag === "Loading" || residency._tag === "Ready" || residency._tag === "Stopping"

/** Post-download optimization where space is short (the CLI). */
export const formatModelOptimization = (progress: ModelOptimizationProgress): string => {
  const label = progress.stage === "compiling" ? t("Compiling") : t("Optimizing")
  return Option.match(
    modelOptimizationFraction(progress),
    {
      onNone: () => label,
      onSome: (fraction) => `${label} ${formatModelLoadPercentage(fraction)}`,
    },
  )
}

/** Whether a stage's fraction measures its work; the others have no progress of their own. */
export const isMeasuredModelLoadStage = (stage: ModelLoadStage): boolean =>
  stage === "compiling" || stage === "optimizing" || stage === "loading_weights"

/** Whole percent done; the tolerance keeps an exact share such as 232 / 400 from reading one low. */
export const formatModelLoadPercentage = (fraction: number): string =>
  `${Math.floor(fraction * 100 + 1e-9)}%`

/** Memory a ready model holds across every memory domain. */
export const modelMemoryBytes = (allocation: ModelInstanceAllocation): number =>
  allocation.memoryDomains.reduce(
    (total, domain) => total + domain.modelBytes + domain.contextBytes + domain.computeBytes + domain.auxiliaryBytes,
    0,
  )

export const formatModelMemory = (allocation: ModelInstanceAllocation): string =>
  formatMemorySize(modelMemoryBytes(allocation))
