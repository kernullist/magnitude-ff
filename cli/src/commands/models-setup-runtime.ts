import {
  deriveHardwareRoles,
  formatLocalModelDisplayName,
  formatModelLoadPercentage,
  formatModelLoadStage,
  formatStorageSize,
  isMeasuredModelLoadStage,
  modelDownloadFailureMessage,
  readyToChat,
  startingChoices,
} from "@magnitudedev/client-common"
import {
  LocalModelSyncOutcomeSchema,
  ModelIdSchema,
  acquisitionFailure,
  acquisitionProgress,
  comparisonTokensPerSecond,
  localModelResidency,
  type CountryCode,
  type LocalModel,
  type ModelId,
} from "@magnitudedev/sdk"
import { Duration, Effect, Option, Schema } from "effect"
import { addressableModels, catalogProducts, readCatalog, readHardware, readRecommendations, withClient, type CliModelsClient } from "./inference-client"
import { parseCountry, recommendedCatalogModels } from "./inference-runtime"
import { assessmentPlacement, assessmentSpeed, modelAssessment, modelQuant, plural, residencyFailureReason } from "./model-format"
import { ModelCommandError } from "./model-references"
import { asJson, commandEffect, jsonDocument, type JsonOption } from "./output"

export const SetupResultSchema = Schema.Struct({
  modelId: ModelIdSchema,
  outcome: LocalModelSyncOutcomeSchema,
})
type SetupResult = typeof SetupResultSchema.Type

export const setupJson = jsonDocument(SetupResultSchema, (result: SetupResult) => result)

/** What a poll says: how far the work is, the value it ended with, or that nothing is under way and why. */
type Poll<A> =
  | { readonly _tag: "Waiting"; readonly progress: string }
  | { readonly _tag: "Done"; readonly value: A }
  | { readonly _tag: "Stopped"; readonly message: string }
const waiting = (progress: string): Poll<never> => ({ _tag: "Waiting", progress })
const done = <A>(value: A): Poll<A> => ({ _tag: "Done", value })
const stopped = (message: string): Poll<never> => ({ _tag: "Stopped", message })

/** The service's model state follows an accepted request a moment later, so stopped work counts once seen this often in a row. */
const STOPPED_POLLS = 5

/** Polls until done, writing each new progress line to stderr, which keeps stdout the command's one result. */
const poll = <A>(read: Effect.Effect<Poll<A>, unknown>, interval: Duration.DurationInput): Effect.Effect<A, unknown> => {
  const next = (last: string | null, stops: number): Effect.Effect<A, unknown> => Effect.flatMap(read, (state) => {
    switch (state._tag) {
      case "Done": return Effect.succeed(state.value)
      case "Stopped": return stops + 1 >= STOPPED_POLLS
        ? Effect.fail(new ModelCommandError({ message: state.message }))
        : Effect.delay(Effect.suspend(() => next(last, stops + 1)), interval)
      case "Waiting":
        if (state.progress !== last) process.stderr.write(`${state.progress}\n`)
        return Effect.delay(Effect.suspend(() => next(state.progress, 0)), interval)
    }
  })
  return next(null, 0)
}

const chosenSpeed = (model: LocalModel): number | null => Option.getOrNull(Option.flatMap(modelAssessment(model), (assessment) =>
  assessment._tag === "Fits"
    ? comparisonTokensPerSecond(assessment.residency.performance, assessment.served.contextLength)
    : Option.none()))

/** The first model the app would offer to start with here, once every quant is measured. */
const readBestModel = (client: CliModelsClient, country: Option.Option<CountryCode>): Effect.Effect<Poll<LocalModel>, unknown> =>
  Effect.all([readCatalog(client), readRecommendations(client, country)]).pipe(Effect.map(([catalog, recommendations]): Poll<LocalModel> => {
    if (catalog._tag === "Initializing") return waiting("Reading this computer's hardware and models.")
    if (!recommendations.complete) {
      return waiting(`Measuring how models run here: ${plural(recommendations.rungs - recommendations.measured, "quant")} left.`)
    }
    const recommended = recommendedCatalogModels(recommendations, catalogProducts(catalog), Number.MAX_SAFE_INTEGER)
    const { choices } = startingChoices(recommended, ({ recommendation, chosen }) =>
      ({ meetsTarget: recommendation.meetsTarget, speed: chosenSpeed(chosen) }))
    return choices[0] === undefined
      ? stopped("No recommended model fits this computer's memory and free disk space.")
      : done(choices[0].chosen)
  }))

const readModel = (client: CliModelsClient, modelId: ModelId): Effect.Effect<Option.Option<LocalModel>, unknown> =>
  Effect.map(readCatalog(client), (catalog) =>
    Option.fromNullable(addressableModels(catalog).find((model) => model.modelId === modelId)))

const transferProgress = (model: LocalModel): string => {
  const progress = acquisitionProgress(model.acquisitionState)
  if (progress === undefined) return "Preparing the model."
  return progress.stage === "downloading" && progress.totalBytes > 0
    ? `Downloading: ${Math.floor(progress.completedBytes / progress.totalBytes * 20) * 5}% of ${formatStorageSize(progress.totalBytes)}`
    : `Download: ${progress.stage.replaceAll("_", " ")}`
}

const readDownload = (client: CliModelsClient, modelId: ModelId): Effect.Effect<Poll<void>, unknown> =>
  Effect.map(readModel(client, modelId), Option.match({
    onNone: () => stopped(`${modelId} is no longer on this computer.`),
    onSome: (model): Poll<void> => {
      const { acquisitionState, servingState } = model
      const failure = acquisitionFailure(acquisitionState)
      if (failure !== undefined) return stopped(modelDownloadFailureMessage(failure))
      if (acquisitionState._tag === "NotInstalled") return stopped(`The download of ${modelId} was cancelled.`)
      if (acquisitionProgress(acquisitionState) !== undefined) return waiting(transferProgress(model))
      if (acquisitionState._tag === "Optimizing") return waiting("Optimizing the model for this computer.")
      if (servingState._tag === "Assessing"
        || Option.exists(modelAssessment(model), (assessment) => assessment._tag === "Fits" && assessment.residency.performance._tag === "Pending")) {
        return waiting("Checking the downloaded model.")
      }
      return readyToChat(model)
        ? done(undefined)
        : stopped(`${modelId} can't be loaded on this computer now. See: magnitude models show ${modelId}`)
    },
  }))

const readLoad = (client: CliModelsClient, modelId: ModelId): Effect.Effect<Poll<void>, unknown> =>
  Effect.map(readModel(client, modelId), (found): Poll<void> => {
    const residency = Option.getOrUndefined(Option.flatMap(found, localModelResidency))
    switch (residency?._tag) {
      case "Ready": return done(undefined)
      case "Requested": return waiting("Loading the model.")
      case "Loading": return waiting(isMeasuredModelLoadStage(residency.stage)
        ? `${formatModelLoadStage(residency.stage)} ${formatModelLoadPercentage(Math.floor(residency.fraction * 10) / 10)}`
        : formatModelLoadStage(residency.stage))
      default: return stopped(Option.match(Option.flatMap(found, residencyFailureReason), {
        onNone: () => `${modelId} didn't finish loading. Try again: magnitude models load ${modelId}`,
        onSome: (reason) => `${modelId} didn't load: ${reason}`,
      }))
    }
  })

/** Chooses, downloads and loads the best model for this computer. Stopping the command leaves a started download running. */
export const setupModel = (
  countryInput: string | undefined,
  options: JsonOption = {},
  interval: Duration.DurationInput = Duration.seconds(1),
) => commandEffect({
  effect: Effect.flatMap(parseCountry(countryInput), (country) => withClient((client) => Effect.gen(function* () {
    const model = yield* poll(readBestModel(client, country), interval)
    const { modelId } = model
    const memory = deriveHardwareRoles(yield* readHardware(client)).servingMemory
    const assessment = modelAssessment(model)
    process.stderr.write(`Best for this computer: ${formatLocalModelDisplayName(model)} - ${modelQuant(model)} - ${formatStorageSize(model.storageBytes)}`
      + ` - ${assessmentSpeed(assessment)} - ${assessmentPlacement(assessment, memory)}\n`)
    const { outcome } = yield* client.models.syncLocalModel({ modelId, context: Option.none() })
    yield* poll(readDownload(client, modelId), interval)
    yield* client.models.load({ modelId })
    yield* poll(readLoad(client, modelId), interval)
    return { modelId, outcome }
  }))),
  render: ({ modelId }) => `${modelId} is loaded and ready to use.\n`,
  json: asJson(options, setupJson),
})
