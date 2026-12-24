import { DateTime, Option } from "effect"
import type { AgentEvent, StoredFile, ToolCallOutcome, UserPart } from "@magnitudedev/acn-protocol/schemas/agent-event"
import { BlobId, StepId, ToolCallId, TurnId } from "@magnitudedev/acn-protocol/schemas/identifier"
import type { ModelFailure, ModelFailureType } from "@magnitudedev/acn-protocol/schemas/model-call"
import type { SessionConfig } from "@magnitudedev/acn-protocol/schemas/transcript"
import { titleFromParts } from "../session/record"
import { type Attachment, attachmentId, type EarlierChatEvent, type EarlierResponseEnded } from "./events"

// An earlier chat as the session it becomes. Each response, by its latest attempt, is a turn of one step, or of several
// when it called tools, since a step now ends with its calls. Every turn is closed, so opening the session never starts
// the model again.

type Of<Tag extends EarlierChatEvent["_tag"]> = Extract<EarlierChatEvent, { readonly _tag: Tag }>

export interface ConvertedChat {
  readonly events: ReadonlyArray<AgentEvent>
  readonly config: SessionConfig
  readonly attachments: ReadonlyArray<Attachment>
}

/** What is kept of an attachment: an image as it was, and of any other file the text that was taken from it. */
export const attachmentFile = (attachment: Attachment, bytes: number): StoredFile => {
  const base = { durationMs: Option.none(), bytes, id: BlobId.make(attachmentId(attachment)) }
  if (attachment._tag === "image") {
    const { name, mediaType, width, height } = attachment.image
    return { ...base, mediaType, name: Option.some(name), width: Option.some(width), height: Option.some(height), truncated: Option.none() }
  }
  return {
    ...base, mediaType: "text/plain",
    // Named for what it now is, so nothing tries to open a PDF's text as a PDF.
    name: Option.some(attachment._tag === "file" ? `${attachment.name}.txt` : attachment.name),
    width: Option.none(), height: Option.none(),
    truncated: attachment.truncated ? Option.some(true) : Option.none(),
  }
}

const failureTypes: Readonly<Record<string, ModelFailureType>> = {
  context_length_exceeded: "context_exceeded",
  unreachable: "transport",
  rejected: "invalid_request",
  protocol: "invalid_response",
}

const failureOf = (error: Extract<EarlierResponseEnded["outcome"], { _tag: "failed" }>["error"]): ModelFailure => ({
  type: failureTypes[error._tag === "inference" ? error.code : error._tag] ?? (error._tag === "inference" ? "server" : "unknown"),
  message: error.message,
  retryable: false,
})

const toolOutcome = (ended: Of<"tool_ended"> | undefined): ToolCallOutcome => {
  if (ended === undefined) return { _tag: "interrupted", content: Option.none(), details: Option.none() }
  return ended.outcome._tag === "failed"
    ? { _tag: "failed", message: ended.outcome.message, content: Option.none(), details: Option.none() }
    : {
        _tag: "completed", details: Option.none(),
        // What a window showed was never kept.
        content: [{ _tag: "text", text: `${ended.outcome.summary}. What it showed is no longer available.`, saved: Option.none(), truncated: Option.none() }],
      }
}

type Body = Of<"response_output"> | Of<"tool_requested">

/** A response's output and calls by step: a step's calls are its last part. */
const stepsOf = (body: ReadonlyArray<Body>): ReadonlyArray<ReadonlyArray<Body>> => {
  const steps: Body[][] = [[]]
  for (const event of body) {
    if (event._tag === "response_output" && steps.at(-1)!.at(-1)?._tag === "tool_requested") steps.push([])
    steps.at(-1)!.push(event)
  }
  return steps
}

interface Response {
  readonly started: Of<"response_started">
  readonly body: Body[]
  readonly tools: Of<"tool_ended">[]
  ended?: EarlierResponseEnded
}

const responseEvents = ({ started, body, tools, ended }: Response): ReadonlyArray<AgentEvent> => {
  const turnId = TurnId.make(started.responseId)
  const steps = stepsOf(body)
  const events: AgentEvent[] = [{ _tag: "turn_started", time: started.time, turnId }]
  let time = started.time
  let calls = 0
  steps.forEach((step, index) => {
    const stepId = StepId.make(index === 0 ? started.responseId : `${started.responseId}-${index + 1}`)
    const { stop, ...settings } = started.settings
    events.push({
      _tag: "step_started", time, stepId, turnId, model: started.model, mode: "chat",
      params: { ...settings, reasoningEffort: started.reasoningEffort, stop: stop.length > 0 ? Option.some(stop) : Option.none() },
    })
    const requested: Array<{ readonly callId: ToolCallId; readonly event: Of<"tool_requested"> }> = []
    // Output of one kind that follows on is one part: it was stored in the groups it arrived in.
    let open: { readonly part: "text" | "reasoning"; readonly time: DateTime.Utc; text: string; until: number } | undefined
    const close = () => {
      if (open === undefined) return
      const durationMs = Math.max(0, open.until - DateTime.toEpochMillis(open.time))
      events.push({ _tag: "step_output", time: open.time, stepId, part: open.part, text: open.text, durationMs: durationMs > 0 ? Option.some(durationMs) : Option.none() })
      open = undefined
    }
    for (const event of step) {
      time = DateTime.max(time, event.time)
      if (event._tag === "tool_requested") {
        close()
        // A call's ID was its response's own, and is now the session's.
        const callId = ToolCallId.make(`${started.responseId}-call-${++calls}`)
        requested.push({ callId, event })
        events.push({ _tag: "step_tool_call", time: event.time, stepId, callId, name: event.tool || "unknown", input: event.arguments })
        continue
      }
      const until = DateTime.toEpochMillis(event.time) + event.at.at(-1)!
      if (open?.part !== event.part) {
        close()
        open = { part: event.part, time: event.time, text: "", until }
      }
      open!.text += event.deltas.join("")
      open!.until = until
      time = DateTime.max(time, DateTime.unsafeMake(until))
    }
    close()
    for (const { callId, event } of requested) {
      const done = tools.find((tool) => tool.callId === event.callId)
      if (done !== undefined) time = DateTime.max(time, done.time)
      events.push(
        { _tag: "tool_call_started", time: event.time, callId },
        { _tag: "tool_call_ended", time: done?.time ?? time, callId, outcome: toolOutcome(done) },
      )
    }
    const last = index === steps.length - 1
    if (!last) {
      events.push({ _tag: "step_ended", time, stepId, outcome: { _tag: "completed", finishReason: "tool_calls" }, usage: Option.none(), timings: Option.none() })
      return
    }
    if (ended !== undefined) time = DateTime.max(time, ended.time)
    const outcome = ended?.outcome
    events.push({
      _tag: "step_ended", time, stepId,
      outcome: outcome?._tag === "finished" ? { _tag: "completed", finishReason: outcome.finishReason }
        : outcome?._tag === "failed" ? { _tag: "failed", failure: failureOf(outcome.error) }
        : { _tag: "interrupted" },
      usage: Option.map(ended?.usage ?? Option.none(), (usage) => ({
        inputTokens: usage.promptTokens, outputTokens: usage.completionTokens, cachedTokens: Option.some(usage.cachedTokens),
        cacheWriteTokens: Option.none(), reasoningTokens: Option.none(), draftTokens: usage.draftTokens, acceptedDraftTokens: usage.draftAcceptedTokens,
      })),
      timings: Option.map(ended?.timings ?? Option.none(), (timings) => ({
        prefillMs: Option.some(timings.promptMs), decodeMs: Option.some(timings.predictedMs), timeToFirstTokenMs: Option.some(timings.timeToFirstTokenMs),
      })),
    }, {
      _tag: "turn_ended", time, turnId,
      outcome: outcome?._tag === "finished" ? { _tag: "completed", limit: Option.none() }
        : outcome?._tag === "failed" ? { _tag: "failed", reason: "step_failed" }
        // One without an end was running when the service was killed.
        : { _tag: "interrupted", by: outcome?.by ?? "shutdown" },
    })
  })
  return events
}

/** The session an earlier chat becomes, or none when it holds no message. `sizes` gives the bytes kept of each attachment. */
export const convertChat = (
  title: string,
  log: ReadonlyArray<EarlierChatEvent>,
  sizes: ReadonlyMap<string, number>,
): Option.Option<ConvertedChat> => {
  const items: Array<Of<"message_sent"> | Response> = []
  const responses = new Map<string, Response>()
  for (const event of log) {
    switch (event._tag) {
      case "message_sent":
        items.push(event)
        break
      case "response_started": {
        const response: Response = { started: event, body: [], tools: [] }
        const replaced = Option.getOrUndefined(event.replaces)
        const at = replaced === undefined ? -1 : items.findIndex((item) => "started" in item && item.started.responseId === replaced)
        if (at >= 0) items.splice(at, 1)
        items.push(response)
        responses.set(event.responseId, response)
        break
      }
      case "response_output":
      case "tool_requested":
        responses.get(event.responseId)?.body.push(event)
        break
      case "tool_ended":
        responses.get(event.responseId)?.tools.push(event)
        break
      case "response_ended": {
        const response = responses.get(event.responseId)
        if (response !== undefined) response.ended = event
      }
    }
  }
  const first = items.find((item) => "messageId" in item)
  const last = [...responses.values()].at(-1)
  // Without a response no model is known, and there is nothing to go on from.
  if (first === undefined || last === undefined) return Option.none()

  const attachments: Attachment[] = []
  const partsOf = (message: Of<"message_sent">): ReadonlyArray<UserPart> => [
    ...(message.text.length > 0 ? [{ _tag: "text", text: message.text } as const] : []),
    ...message.attachments.map((attachment): UserPart => {
      attachments.push(attachment)
      return { _tag: "file", file: attachmentFile(attachment, sizes.get(attachmentId(attachment)) ?? 0) }
    }),
  ]
  const events: AgentEvent[] = [{ _tag: "session_started", time: log[0]!.time }]
  let derived: string | undefined
  for (const item of items) {
    if ("started" in item) {
      events.push(...responseEvents(item))
    } else {
      const parts = partsOf(item)
      derived ??= titleFromParts(parts)
      events.push({ _tag: "message_sent", time: item.time, messageId: item.messageId, parts })
    }
  }
  if (title !== derived && title.trim().length > 0) events.push({ _tag: "session_renamed", time: events.at(-1)!.time, title })
  return Option.some({
    events, attachments,
    config: { model: Option.some(last.started.model), reasoningEffort: last.started.reasoningEffort, mode: "chat", cwd: Option.none() },
  })
}
