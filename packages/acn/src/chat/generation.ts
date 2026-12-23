import { Array as Arr, Cause, Clock, Data, DateTime, Duration, Effect, Option, Queue, Scope, Stream, Take } from "effect"
import type { EventSettlementError, WorkerInterruption } from "@magnitudedev/event-engine"
import {
  engineMetrics,
  type LivePhase,
  type LiveProgress,
  outcomeStatus,
  type ResponseFailure,
  type ResponseOutcome,
  type ResponseOutputPart,
  type ResponsePhase,
  type ResponseTimings,
  type ResponseUsage,
  type ToolOutcome,
} from "@magnitudedev/acn-protocol"
import type * as Native from "@magnitudedev/icn-protocol/schemas"
import { type ChatStoreError, isChatStoreError } from "@magnitudedev/storage"
import { InferenceActivity } from "../inference-activity"
import { AcnServiceLifecycle } from "../service-lifecycle"
import { ServingUsage, ServingUsageRecord } from "../serving-usage"
import { ChatAttachmentReader, ChatEngine, ResponseActivity, storageFailed } from "./engine"
import { isResponse, Transcript } from "./folds"
import { ChatInference, requestRejected } from "./inference"
import { buildRequest, historyAttachmentIds, historyHasImages } from "./request"
import { type ComputerSession, computerTools, ComputerView, type ToolResult } from "../computer/view"

// Runs each started response: builds its request, streams it, and records what the stream shows.
// Output is recorded in groups of one part each, no longer than this, so a crash loses under this
// much of it; live viewers see every delta at once, through `ResponseActivity`.
const groupSpan = 1000

/** The most turns of a response that call tools, and the most failed calls in a row, before the model must answer with what it has. */
const TOOL_LIMIT = 10
const TOOL_FAILURE_LIMIT = 3

/** A moment of the response, by the monotonic clock. */
type Instant = bigint

const now: Effect.Effect<Instant> = Clock.currentTimeNanos

/** Milliseconds from one instant to a later one. */
const elapsed = (from: Instant, to: Instant) => Number(to - from) / 1_000_000

/**
 * Where a response's times are measured from: the wall clock read once, as the monotonic clock
 * stood then. The wall clock is never read again for the response, so every time it records is
 * this one plus the monotonic time since, and a wall clock stepped meanwhile cannot reorder them.
 * The command recorded the response's start by its own reading, so the anchor is never before it.
 */
interface Anchor {
  readonly wall: number
  readonly mono: Instant
}

/** The whole milliseconds of the wall clock at this instant, as the response measures it. */
const wallAt = (anchor: Anchor, instant: Instant) => anchor.wall + Math.floor(elapsed(anchor.mono, instant))

interface Group {
  readonly part: ResponseOutputPart
  readonly started: Instant
  readonly deltas: Arr.NonEmptyArray<string>
  readonly at: Arr.NonEmptyArray<number>
}

// What the stream has shown so far that the end and serving usage record.
interface Observed {
  group: Option.Option<Group>
  firstOutput: Option.Option<Instant>
  /** Whether the request reached inference: only a response that did has serving usage. */
  requested: boolean
  finishReason: Option.Option<string>
  /** What the engine reported of the turns before this one, and its latest report of this one. */
  earlier: Option.Option<Report>
  report: Option.Option<Report>
  /** The tools this turn has called so far, by their place in the stream. */
  calls: Map<number, ToolCall>
}

/** A tool call as it streams in: its ID and name once, and its arguments in pieces. */
interface ToolCall {
  id: string
  tool: string
  arguments: string
}

/** The engine's timings report, as the response records it: its counts and its durations. */
interface Report {
  readonly usage: ResponseUsage
  readonly timings: ResponseTimings
}

const phaseOf = (progress: Native.ChatCompletionProgress): ResponsePhase => {
  switch (progress.phase) {
    case "model_loading":
      return { _tag: "model_loading", stage: progress.stage }
    case "queued":
      return { _tag: "queued" }
    case "preparing":
      return { _tag: "preparing" }
    case "prefill":
      return { _tag: "prefill" }
    case "generating":
      return { _tag: "generating" }
  }
}

/** How far through its phase the response is, when the engine says. */
const progressOf = (progress: Native.ChatCompletionProgress): Option.Option<LiveProgress> => {
  switch (progress.phase) {
    case "model_loading":
      return Option.map(progress.details, (details) => ({ _tag: "model_loading", details }))
    case "prefill":
      return Option.some({
        _tag: "prefill",
        completedTokens: progress.completed_tokens,
        totalTokens: progress.total_tokens,
        cachedTokens: progress.cached_tokens,
      })
    default:
      return Option.none()
  }
}

/**
 * The engine's timings report as counts and durations. Its `prompt_n` leaves out the prompt tokens
 * found in the cache, `cache_n`, so the prompt's tokens are their sum.
 */
const reportOf = (timings: Native.Timings): Report => ({
  usage: {
    promptTokens: timings.prompt_n + timings.cache_n,
    cachedTokens: timings.cache_n,
    completionTokens: timings.predicted_n,
    draftTokens: timings.draft_n,
    draftAcceptedTokens: timings.draft_n_accepted,
  },
  timings: {
    promptMs: timings.prompt_ms,
    predictedMs: timings.predicted_ms,
    samplerMs: timings.sampler_ms,
    parserMs: timings.parser_ms,
    timeToFirstTokenMs: timings.time_to_first_token_ms,
  },
})

const added = (a: Option.Option<number>, b: Option.Option<number>) =>
  Option.match(a, { onNone: () => b, onSome: (left) => Option.some(left + Option.getOrElse(b, () => 0)) })

/** Two turns' reports as one: every count and duration summed, and the first token's time the first turn's. */
const joinReports = (earlier: Option.Option<Report>, latest: Report): Report =>
  Option.match(earlier, {
    onNone: () => latest,
    onSome: ({ usage, timings }) => ({
      usage: {
        promptTokens: usage.promptTokens + latest.usage.promptTokens,
        cachedTokens: usage.cachedTokens + latest.usage.cachedTokens,
        completionTokens: usage.completionTokens + latest.usage.completionTokens,
        draftTokens: added(usage.draftTokens, latest.usage.draftTokens),
        draftAcceptedTokens: added(usage.draftAcceptedTokens, latest.usage.draftAcceptedTokens),
      },
      timings: {
        promptMs: timings.promptMs + latest.timings.promptMs,
        predictedMs: timings.predictedMs + latest.timings.predictedMs,
        samplerMs: timings.samplerMs + latest.timings.samplerMs,
        parserMs: timings.parserMs + latest.timings.parserMs,
        timeToFirstTokenMs: timings.timeToFirstTokenMs,
      },
    }),
  })

/** The report as a response's end and its metrics hold it: both or neither. */
const reported = (report: Option.Option<Report>) => ({
  usage: Option.map(report, ({ usage }) => usage),
  timings: Option.map(report, ({ timings }) => timings),
})

const failed = (error: ResponseFailure): ResponseOutcome => ({ _tag: "failed", error })

/** Output that could not be recorded, for the store's reason: it ends the response failed for storage. */
class OutputNotRecorded extends Data.TaggedError("OutputNotRecorded")<{
  readonly error: Extract<ResponseFailure, { readonly _tag: "storage" }>
}> {}

/** The service began to stop before the response could look at the computer again. */
class ShuttingDown extends Data.TaggedError("ShuttingDown")<{}> {}

/** How an interruption ends the response: a stop or a shutdown, or nothing to record for a removed chat. */
const interrupted = (interruption: WorkerInterruption): Option.Option<ResponseOutcome> => {
  switch (interruption._tag) {
    case "Interrupted":
      return Option.some({ _tag: "stopped", by: "user" })
    case "Closed":
      return Option.some({ _tag: "stopped", by: "shutdown" })
    case "Removed":
      return Option.none()
  }
}

/** Output that could not be recorded ends the response: it failed, for the store's reason. */
const outputNotRecorded = (
  error: EventSettlementError | ChatStoreError
): Effect.Effect<never, OutputNotRecorded | EventSettlementError> =>
  isChatStoreError(error)
    ? Effect.fail(new OutputNotRecorded({ error: { _tag: "storage", message: storageFailed(error).message } }))
    : Effect.fail(error)

/** Generates each started response, one at a time per chat. */
export const Generation = ChatEngine.Worker.define({
  name: "Generation",
  reads: [Transcript],
  handlers: (on) => [
    // Only the stream is interruptible, so every interrupted handler still ends its response.
    on.event("response_started", ({ event: started, read, emit, update, interruption }) => Effect.uninterruptibleMask((restore) => Effect.scopedWith((looking) => Effect.gen(function* () {
      // `looking` holds what the response started to look at the computer. It outlasts the stream, so that
      // ending it neither delays the response's end nor lets a stop meanwhile change how it ended.
      const inference = yield* ChatInference
      const attachmentReader = yield* ChatAttachmentReader
      const activity = yield* InferenceActivity
      const lifecycle = yield* AcnServiceLifecycle
      const servingUsage = yield* ServingUsage
      const computerView = yield* ComputerView
      const { responseId } = started
      const begun: Anchor = yield* Effect.all({
        wall: Effect.map(Clock.currentTimeMillis, (wall) => Math.max(wall, DateTime.toEpochMillis(started.time))),
        mono: now,
      })
      const date = (instant: Instant) => DateTime.unsafeMake(wallAt(begun, instant))
      const observed: Observed = {
        group: Option.none(),
        firstOutput: Option.none(),
        requested: false,
        finishReason: Option.none(),
        earlier: Option.none(),
        report: Option.none(),
        calls: new Map(),
      }

      // The open group stays open until it is recorded, so one whose recording failed is tried again
      // at the end. Recording it is not interrupted, so a recorded group is never recorded twice.
      const flushGroup = Effect.suspend(() => Option.match(observed.group, {
        onNone: () => Effect.void,
        onSome: ({ part, started: first, deltas, at }) => Effect.uninterruptible(Effect.zipRight(
          emit({ _tag: "response_output", time: date(first), responseId, part, deltas, at }),
          Effect.sync(() => { observed.group = Option.none() })
        )),
      }))

      const output = (part: ResponseOutputPart, delta: string, received: Instant) => Effect.gen(function* () {
        if (Option.exists(observed.group, (group) => group.part !== part || elapsed(group.started, received) >= groupSpan)) {
          yield* flushGroup
        }
        const group = Option.match(observed.group, {
          onNone: (): Group => ({ part, started: received, deltas: [delta], at: [0] }),
          onSome: (open): Group => ({
            ...open,
            deltas: [...open.deltas, delta],
            at: [...open.at, Math.floor(elapsed(open.started, received))],
          }),
        })
        observed.group = Option.some(group)
        observed.firstOutput = Option.orElse(observed.firstOutput, () => Option.some(received))
        // The delta's time as its group will record it: the group's time plus the delta's offset.
        const time = DateTime.add(date(group.started), { millis: Arr.lastNonEmpty(group.at) })
        yield* update(ResponseActivity, Option.some({ _tag: "output", responseId, part: { _tag: part, text: delta, time: { started: time, ended: time } } }))
      })

      const consume = (chunk: Native.ChatCompletionChunk) => Effect.gen(function* () {
        const received = yield* now
        if (Option.isSome(chunk.progress)) {
          const phase: LivePhase = { phase: phaseOf(chunk.progress.value), progress: progressOf(chunk.progress.value) }
          yield* update(ResponseActivity, Option.some({ _tag: "phase", responseId, phase }))
        }
        if (Option.isSome(chunk.timings)) {
          const report = joinReports(observed.earlier, reportOf(chunk.timings.value))
          observed.report = Option.some(report)
          yield* update(ResponseActivity, Option.some({ _tag: "report", responseId, ...report }))
        }
        const choice = chunk.choices.find((candidate) => candidate.index === 0)
        if (choice === undefined) return
        const reasoning = Option.filter(choice.delta.reasoning_content, (text) => text.length > 0)
        if (Option.isSome(reasoning)) yield* output("reasoning", reasoning.value, received)
        const text = Option.filter(Option.flatMap(choice.delta.content, Option.fromNullable), (value) => value.length > 0)
        if (Option.isSome(text)) yield* output("text", text.value, received)
        for (const piece of Option.getOrElse(choice.delta.tool_calls, () => [])) {
          const call = observed.calls.get(piece.index) ?? { id: "", tool: "", arguments: "" }
          call.id ||= Option.getOrElse(piece.id, () => "")
          call.tool ||= Option.getOrElse(Option.flatMap(piece.function, (part) => part.name), () => "")
          call.arguments += Option.getOrElse(Option.flatMap(piece.function, (part) => part.arguments), () => "")
          observed.calls.set(piece.index, call)
        }
        if (Option.isSome(choice.finish_reason)) observed.finishReason = choice.finish_reason
      }).pipe(Effect.catchAll(outputNotRecorded))

      // Reads chunks as they arrive, and records an open group once its span has passed even when no
      // further chunk arrives.
      const generate = (request: Native.ChatCompletionRequest) => Effect.scoped(Effect.gen(function* () {
        observed.requested = true
        const chunks = yield* Stream.toQueue(inference.generate(request))
        let streaming = true
        while (streaming) {
          const next = yield* Option.match(observed.group, {
            onNone: () => Effect.map(Queue.take(chunks), Option.some),
            onSome: (group) => Effect.flatMap(now, (current) =>
              Queue.take(chunks).pipe(Effect.timeoutOption(Duration.millis(Math.max(0, groupSpan - elapsed(group.started, current)))))),
          })
          if (Option.isNone(next)) {
            yield* flushGroup.pipe(Effect.catchAll(outputNotRecorded))
            continue
          }
          streaming = yield* Take.match(next.value, {
            onEnd: () => Effect.succeed(false),
            onFailure: Effect.failCause,
            onSuccess: (received) => Effect.as(Effect.forEach(received, consume, { discard: true }), true),
          })
        }
      }))

      // A shutdown lets an answer being written finish, but no look at the computer may start or go on once it began.
      const beforeShutdown = <A, E, R>(step: Effect.Effect<A, E, R>) => Effect.flatMap(
        lifecycle.unlessStopping(step),
        Option.match({ onNone: () => Effect.fail(new ShuttingDown()), onSome: Effect.succeed }),
      )

      // Runs the tools a turn called, recording each call and how it ended. What a tool returned stays in memory.
      const results = new Map<string, string>()
      let failures = 0
      let toolTurns = 0
      const runTools = (session: ComputerSession) => Effect.gen(function* () {
        const calls = [...observed.calls.values()]
        observed.calls = new Map()
        yield* flushGroup.pipe(Effect.catchAll(outputNotRecorded))
        let succeeded = false
        for (const call of calls) {
          // The engine's IDs may repeat from one turn to the next; the chat's may not.
          const callId = `${results.size}-${call.id}`
          yield* emit({ _tag: "tool_requested", time: date(yield* now), responseId, callId, tool: call.tool, arguments: call.arguments }).pipe(Effect.catchAll(outputNotRecorded))
          const result: ToolResult = calls.length > 1
            ? { _tag: "failed", message: "Several looks were asked for at once, so none was made.", advice: "Call one tool at a time." }
            : yield* beforeShutdown(session.run(call.tool, call.arguments))
          const outcome: ToolOutcome = result._tag === "succeeded" ? { _tag: "succeeded", summary: result.summary } : { _tag: "failed", message: result.message }
          succeeded ||= result._tag === "succeeded"
          results.set(callId, result._tag === "succeeded" ? result.content : `Error: ${result.message} ${result.advice}`.trim())
          yield* emit({ _tag: "tool_ended", time: date(yield* now), responseId, callId, outcome }).pipe(Effect.catchAll(outputNotRecorded))
        }
        // Counted by turn: several calls refused together are one mistake, which the model may correct.
        failures = succeeded ? 0 : failures + 1
        toolTurns += 1
      })

      // One turn of the model, and another after every turn that called tools.
      const stream = Effect.scoped(Effect.gen(function* () {
        const transcript = yield* read.get(Transcript)
        const history = Arr.takeWhile(transcript, (message) => message.id !== responseId)
        const ids = historyAttachmentIds(history)
        const attachments = ids.length === 0
          ? new Map()
          : yield* attachmentReader.read(ids).pipe(Effect.catchAll(outputNotRecorded))
        const vision = historyHasImages(history)
          ? yield* inference.models.pipe(
              Effect.map((served) =>
                served.data.some((candidate) => candidate.id === started.model && candidate.architecture.input_modalities.includes("image"))
              ),
              Effect.catchAll(() => Effect.succeed(false)),
            )
          : false
        if (!started.computer) {
          return yield* generate(yield* buildRequest(history, started, { attachments, vision }).pipe(Effect.mapError(() => requestRejected)))
        }
        const session = yield* Effect.provideService(computerView.session, Scope.Scope, looking)
        for (;;) {
          const answerNow = toolTurns >= TOOL_LIMIT || failures >= TOOL_FAILURE_LIMIT
          const response = (yield* read.get(Transcript)).find(isResponse(responseId))
          // The response's limit covers all its turns together.
          const used = Option.match(observed.report, { onNone: () => 0, onSome: ({ usage }) => usage.completionTokens })
          const settings = { ...started.settings, maxOutputTokens: Option.map(started.settings.maxOutputTokens, (limit) => Math.max(1, limit - used)) }
          yield* generate(yield* buildRequest(history, { ...started, settings }, {
            attachments,
            vision,
            tools: computerTools,
            answerNow,
            ...(response === undefined || results.size === 0 ? {} : { progress: { response, results } }),
          }).pipe(Effect.mapError(() => requestRejected)))
          // A turn cut short may hold half a call, so only one that ended by calling tools runs them.
          if (answerNow || !Option.contains(observed.finishReason, "tool_calls") || observed.calls.size === 0) return
          yield* beforeShutdown(Effect.void)
          yield* runTools(session)
          yield* beforeShutdown(Effect.void)
          observed.finishReason = Option.none()
          observed.earlier = observed.report
        }
      }))

      // How the response ended, or none for a removed chat. A stream that ends, or fails for
      // inference or for storage, ends the response so, even with an interruption pending; a stream
      // cut short by its interruption alone ends for the reason it was interrupted. Any other
      // failure, a defect among them, fails the handler whether or not an interruption is pending.
      const observe = (streamed: typeof stream) => streamed.pipe(
        // The request asks for timings, which the engine reports with a response's first output and
        // its finish, so a finish without a report breaks the protocol.
        Effect.map(() => Option.some(Option.match(observed.finishReason, {
          onNone: () => failed({ _tag: "unreachable", message: "The inference stream ended before the response finished." }),
          onSome: (finishReason): ResponseOutcome => Option.isSome(observed.report)
            ? { _tag: "finished", finishReason }
            : failed({ _tag: "protocol", message: "The inference stream finished without its timings report." }),
        }))),
        Effect.catchTags({
          InferenceFailed: (failure) => Effect.succeed(Option.some(failed(failure.error))),
          OutputNotRecorded: (failure) => Effect.succeed(Option.some(failed(failure.error))),
          ShuttingDown: () => Effect.succeed(Option.some<ResponseOutcome>({ _tag: "stopped", by: "shutdown" })),
        }),
        Effect.catchAllCause((cause) => Cause.isInterruptedOnly(cause)
          ? Effect.flatMap(interruption, Option.match({
              onNone: () => Effect.failCause(cause),
              onSome: (received) => Effect.succeed(interrupted(received)),
            }))
          : Effect.failCause(cause))
      )

      // A generation interrupted while it waited in its lane ends without streaming.
      const outcome = yield* Effect.flatMap(interruption, Option.match({
        onSome: (received) => Effect.succeed(interrupted(received)),
        onNone: () => Effect.scoped(Effect.zipRight(activity.hold, observe(restore(stream)))),
      }))
      const ended = date(yield* now)
      // The open group is recorded before the end; output that still cannot be recorded ends the
      // response failed for storage.
      const ending = yield* Effect.transposeMapOption(outcome, (decided) => flushGroup.pipe(
        Effect.catchAll(outputNotRecorded),
        Effect.as(decided),
        Effect.catchTag("OutputNotRecorded", (failure) => Effect.succeed(failed(failure.error)))
      ))
      // Serving usage records what was observed of a response that reached inference, once its
      // outcome is decided: whether or not its end is recorded, and also when its chat's removal
      // cut it short.
      const metrics = engineMetrics(reported(observed.report))
      const usage = observed.requested
        ? servingUsage.record({
            id: ServingUsageRecord.fields.id.make(`chat:${responseId}`),
            model: started.model,
            completedAt: DateTime.toEpochMillis(ended),
            input: Option.getOrNull(metrics.inputTokens),
            cached: Option.getOrNull(metrics.cachedTokens),
            output: Option.getOrNull(metrics.outputTokens),
            generationMs: Option.getOrNull(metrics.generationMs),
            firstTokenMs: Option.getOrNull(Option.orElse(metrics.ttftMs, () => Option.map(observed.firstOutput, (first) => elapsed(begun.mono, first)))),
            complete: Option.exists(ending, (decided) => ["completed", "length"].includes(outcomeStatus(decided))),
          })
        : Effect.void
      yield* Effect.transposeMapOption(ending, (decided) => emit({
        _tag: "response_ended",
        time: ended,
        responseId,
        outcome: decided,
        ...reported(observed.report),
      })).pipe(Effect.ensuring(usage))
    })))),
  ],
})
