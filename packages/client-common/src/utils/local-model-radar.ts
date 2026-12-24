import { Option } from "effect"
import {
  comparisonTokensPerSecond,
  localModelIntelligence,
  localModelServingState,
  type GenerationPerformanceEvidence,
  type GenerationPerformanceSamples,
  type LocalModel,
  type LocalModelServingState,
  type LocalModelPerformance,
  type MachineMeasurement,
  type SpeculativeMethod,
} from "@magnitudedev/sdk"
import { formattingLocale, t } from "../i18n"
import { formatContext, formatMemorySize } from "./format-bytes"
import { localModelSpeculativeMethodLabel } from "./model-presentation"

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value))

export interface LocalModelRadarAxis {
  readonly value: Option.Option<number>
  readonly label: string
  readonly detail: string
}

export type LocalModelRadarAxes = readonly [
  LocalModelRadarAxis,
  LocalModelRadarAxis,
  LocalModelRadarAxis,
  LocalModelRadarAxis,
  LocalModelRadarAxis,
]

export const normalizeLocalModelRadarSpeed = (tokensPerSecond: number): number => {
  if (tokensPerSecond <= 30) return clamp01(tokensPerSecond / 30) * 0.5
  if (tokensPerSecond <= 100) return 0.5 + ((tokensPerSecond - 30) / 70) * 0.4
  if (tokensPerSecond >= 1_000) return 1
  return 0.9 + (0.1 * Math.log(tokensPerSecond / 100)) / Math.log(10)
}

type AssessedModel = Extract<LocalModelServingState, {
  readonly _tag: "Assessed"
}>
type ModelAssessment = AssessedModel["assessment"]

const memoryUseRatio = (assessment: ModelAssessment): number => {
  if (assessment._tag !== "Fits") return 1
  return assessment.memory.domains.reduce((highestUse, domain) => {
    const use =
      domain.capacityBytes <= 0
        ? domain.requiredBytes > 0
          ? 1
          : 0
        : domain.requiredBytes / domain.capacityBytes
    return Math.max(highestUse, clamp01(use))
  }, 0)
}

/** Every speculative method's rank, weakest first; the radar spaces them evenly up to the strongest. */
const SPECULATION_RANK: Record<SpeculativeMethod["_tag"], number> = {
  Mtp: 1,
  DFlash: 2,
  DSpark: 3,
  DFlash2: 4,
  LiLiCorr: 5,
}
const STRONGEST_SPECULATION_RANK = Math.max(...Object.values(SPECULATION_RANK))

/** A model's speculation on the radar: none is 0, the strongest method 1. */
const speculationValue = (method: Option.Option<SpeculativeMethod>): number => Option.match(method, {
  onNone: () => 0,
  onSome: ({ _tag }) => SPECULATION_RANK[_tag] / STRONGEST_SPECULATION_RANK,
})

const modelSpeculationValue = (model: LocalModel): number => {
  const serving = Option.getOrUndefined(localModelServingState(model))
  return serving?._tag === "Assessed" ? speculationValue(serving.speculativeMethod) : 0
}

const fidelityLabel = (rank: number): string =>
  rank >= 70 ? t("Very high") : rank >= 45 ? t("High@@fidelity") : rank >= 30 ? t("Medium@@fidelity") : t("Reduced")

const shortVariantLabel = (label: string): string =>
  label.match(/\b(?:IQ|Q)\d+(?:\.\d+)?\b/i)?.[0] ?? label.split(/[ _-]/, 1)[0] ?? label

const quantizationBits = (model: LocalModel): Option.Option<number> => {
  const serving = Option.getOrUndefined(localModelServingState(model))
  if (serving?._tag !== "Assessed") return Option.none()
  for (const candidate of [
    serving.metadata.quantization,
    serving.metadata.quantizationName,
  ]) {
    const bits = candidate.match(/(?:IQ|Q)?(\d+(?:\.\d+)?)\s*(?:[- ]?bit)?/i)?.[1]
    if (bits !== undefined) return Option.some(Number(bits))
  }
  return Option.none()
}

/** A model's fidelity rank, ten per weight bit of its quant (Q4 is 40, Q8 is 80). */
const fidelityRank = (model: LocalModel): Option.Option<number> =>
  Option.map(quantizationBits(model), (bits) => bits * 10)

const memoryFitLabel = (assessment: ModelAssessment): string => {
  const use = memoryUseRatio(assessment)
  if (use <= 0.2) return t("Spacious")
  if (use <= 0.4) return t("Roomy")
  if (use <= 0.6) return t("Comfortable")
  if (use <= 0.8) return t("Snug")
  return t("Tight")
}

/** The context depths an estimated speed's range is shown at, capped at the model's context length. */
export const localModelSpeedRangeContexts = [25_000, 75_000] as const

const thousands = (tokens: number): string => `${tokens / 1_000}K`

/** The explanation behind an estimated speed's info icon. */
export const localModelSpeedTooltip = (): string =>
  t("Decode speed with {contexts} tokens of context; short conversations decode faster. Estimated from measurements of your machine running Magnitude's own kernels. Actual performance will differ. Does not include speculative decoding.", { contexts: localModelSpeedRangeContexts.map(thousands).join("–") })

/** The estimate whose context depth is nearest `contextTokens`. */
const nearestSample = (
  samples: GenerationPerformanceSamples,
  contextTokens: number,
): GenerationPerformanceEvidence => samples.reduce((closest, candidate) =>
  Math.abs(candidate.contextTokens - contextTokens) < Math.abs(closest.contextTokens - contextTokens)
    ? candidate
    : closest)

const measurementLabel = (measurement: MachineMeasurement): string =>
  measurement._tag === "Failed"
    ? t("Measuring this machine failed; retrying at {time}", { time: new Date(measurement.retryAt).toLocaleTimeString(formattingLocale(), {
        hour: "numeric",
        minute: "2-digit",
      }) })
    : t("Measuring this machine…")

/** A fit's speed, resident or streamed, as offered. */
export const performanceRangeSpeedLabel = (
  performance: LocalModelPerformance,
  contextLength: number
): string => {
  switch (performance._tag) {
    case "Pending": return measurementLabel(performance.measurement)
    case "Unavailable": return t("Speed unavailable")
    case "Estimated": {
      const speeds = localModelSpeedRangeContexts
        .map((contextTokens) => nearestSample(performance.samples, Math.min(contextTokens, contextLength)))
        .map(({ estimatedTokensPerSecond }) => Math.round(estimatedTokensPerSecond))
      const lower = Math.min(...speeds)
      const upper = Math.max(...speeds)
      return lower === upper ? `~${lower} tok/s` : `~${lower}–${upper} tok/s`
    }
  }
}

/** The estimated decode speed at the depth models are compared at; none unless the model fits and its speed is estimated. */
export const localModelEstimatedTokensPerSecond = (model: LocalModel): Option.Option<number> => {
  const serving = Option.getOrUndefined(localModelServingState(model))
  if (serving?._tag !== "Assessed" || serving.assessment._tag !== "Fits") return Option.none()
  const { residency: { performance }, served } = serving.assessment
  return comparisonTokensPerSecond(performance, served.contextLength)
}

export const localModelRadarAxes = (
  model: LocalModel
): Option.Option<LocalModelRadarAxes> => {
  const serving = Option.getOrUndefined(localModelServingState(model))
  if (serving?._tag !== "Assessed" || serving.assessment._tag !== "Fits") {
    return Option.none()
  }

  const assessment = serving.assessment
  const performance = assessment.residency.performance
  const speculation = Option.getOrElse(localModelSpeculativeMethodLabel(model), () => t("None@@speculation"))
  const variant = String(model.presentation.variantLabel)
  const fidelity = fidelityRank(model)
  const intelligence = localModelIntelligence(model)
  const axes: LocalModelRadarAxes = [
    {
      value: Option.map(intelligence, (score) => clamp01(score / 100)),
      label: t("INTELLIGENCE"),
      detail: Option.match(intelligence, {
        onNone: () => t("Not rated"),
        onSome: (score) => `${score}%`,
      }),
    },
    {
      value: Option.map(localModelEstimatedTokensPerSecond(model), normalizeLocalModelRadarSpeed),
      label: t("SPEED"),
      detail: performanceRangeSpeedLabel(performance, assessment.served.contextLength),
    },
    {
      value: Option.some(modelSpeculationValue(model)),
      label: t("SPECULATION"),
      detail: speculation,
    },
    {
      value: Option.some(1 - memoryUseRatio(assessment)),
      label: t("FIT"),
      detail: `${memoryFitLabel(assessment)} (${formatMemorySize(
        assessment.memory.totalRequiredBytes
      )})`,
    },
    {
      value: Option.map(fidelity, (rank) => clamp01(rank / 100)),
      label: t("FIDELITY"),
      detail: Option.match(fidelity, {
        onNone: () => t("Not rated ({variant})", { variant }),
        onSome: (rank) => `${fidelityLabel(rank)} (${shortVariantLabel(variant)})`,
      }),
    },
  ]
  return axes.every(
    ({ value }) => Option.isNone(value) || Number.isFinite(value.value)
  )
    ? Option.some(axes)
    : Option.none()
}

/** How much of this computer's usable memory the model needs when it fits, from 0 to 1. */
export const localModelMemoryUse = (model: LocalModel): Option.Option<number> => {
  const serving = Option.getOrUndefined(localModelServingState(model))
  return serving?._tag === "Assessed" && serving.assessment._tag === "Fits" ? Option.some(memoryUseRatio(serving.assessment)) : Option.none()
}

/** What a model card states beyond its fit: catalog intelligence and the estimated speed range. */
export interface LocalModelFacts {
  readonly intelligence: Option.Option<number>
  readonly speed: Option.Option<string>
}

export const localModelFacts = (model: LocalModel): LocalModelFacts => {
  const serving = Option.getOrUndefined(localModelServingState(model))
  const fits = serving?._tag === "Assessed" && serving.assessment._tag === "Fits" ? serving.assessment : undefined
  return {
    intelligence: localModelIntelligence(model),
    speed: fits === undefined
      ? Option.none()
      : Option.some(performanceRangeSpeedLabel(fits.residency.performance, fits.served.contextLength)),
  }
}

export interface LocalModelMemoryPart {
  readonly label: string
  readonly bytes: number
}

/** What a fitting model's memory holds, in order: weights, context at the length it is served at, and overhead. */
export const localModelMemoryParts = (assessment: Extract<ModelAssessment, { readonly _tag: "Fits" }>): readonly [LocalModelMemoryPart, LocalModelMemoryPart, LocalModelMemoryPart] => [
  { label: t("Weights"), bytes: assessment.memory.breakdown.weightsBytes },
  { label: t("{length} context", { length: formatContext(assessment.served.contextLength) }), bytes: assessment.memory.breakdown.contextBytes },
  { label: t("Overhead"), bytes: assessment.memory.breakdown.overheadBytes },
]

/** The full context a fitting model is served below, which this computer has no memory for. */
export const localModelUnservedContext = (
  assessment: Extract<ModelAssessment, { readonly _tag: "Fits" }>,
  contextChoice?: LocalModel["contextChoice"],
): Option.Option<string> =>
  contextChoice?._tag !== "Fixed" && assessment.served.contextLength < assessment.profile.contextLength
    ? Option.some(t("full {length} doesn’t fit", { length: formatContext(assessment.profile.contextLength) }))
    : Option.none()
