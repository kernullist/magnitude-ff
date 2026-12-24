import { Option } from "effect"
import { t, formattingLocale } from "@magnitudedev/client-common"
import type { MachineMeasurement, MachineMeasurementPhase } from "@magnitudedev/sdk"

export const hardwareBenchmarkTitle = () => t("Benchmarking your hardware")

const phaseSubtitles = (): Record<MachineMeasurementPhase, string> => ({
  Baseline: t("Testing baseline compute"),
  MemoryAndStorage: t("Testing memory and SSD speed"),
  TokenGeneration: t("Testing token generation speed"),
  PromptProcessing: t("Testing prompt processing speed"),
  LongContextAttention: t("Testing long-context attention"),
})

/** Shared status view for the hardware benchmark across onboarding and the Models empty state. */
export interface HardwareBenchmarkView {
  readonly title: string
  readonly subtitle: string
  readonly percent: number | null
  readonly fraction: number | null
  readonly failed: boolean
}

const retryLabel = (retryAt: number): string => {
  const formatted = new Date(retryAt).toLocaleTimeString(formattingLocale(), { hour: "numeric", minute: "2-digit" })
  return t("Could not benchmark hardware · retrying at {time}", { time: formatted })
}

/**
 * Standardized benchmark state while recommendations are still settling. Returns `null` once recommendations are
 * complete.
 */
export const hardwareBenchmarkView = (
  measurement: MachineMeasurement | null,
  complete: boolean,
  hasGpu = true,
): HardwareBenchmarkView | null => {
  if (complete) return null
  if (measurement === null) {
    return {
      title: hardwareBenchmarkTitle(),
      subtitle: phaseSubtitles().Baseline,
      percent: 0,
      fraction: 0,
      failed: false,
    }
  }
  switch (measurement._tag) {
    case "Unmeasured":
      return {
        title: hardwareBenchmarkTitle(),
        subtitle: hasGpu ? t("Waiting for your GPU to be free") : t("Waiting for your machine to be ready"),
        percent: null,
        fraction: null,
        failed: false,
      }
    case "Measuring": {
      const progress = Option.getOrNull(measurement.progress)
      const fraction = progress ? Math.min(1, Math.max(0, progress.completed / progress.total)) : 0
      return {
        title: hardwareBenchmarkTitle(),
        subtitle: progress ? phaseSubtitles()[progress.phase] : phaseSubtitles().Baseline,
        percent: Math.round(fraction * 100),
        fraction,
        failed: false,
      }
    }
    case "Measured":
      return {
        title: hardwareBenchmarkTitle(),
        subtitle: t("Ranking models for your machine"),
        percent: 100,
        fraction: 1,
        failed: false,
      }
    case "Failed":
      return {
        title: hardwareBenchmarkTitle(),
        subtitle: retryLabel(measurement.retryAt),
        percent: null,
        fraction: null,
        failed: true,
      }
  }
}
