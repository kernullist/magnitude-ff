import { Schema } from "effect"
import { Millis, optional, tagged } from "@magnitudedev/acn-protocol/schemas/codec"
import { MessageId } from "@magnitudedev/acn-protocol/schemas/identifier"
import { ServingModelId } from "@magnitudedev/acn-protocol/schemas/serving-usage"

// The events of a chat as Magnitude kept them before 0.3.51, every chat in one `chats.sqlite`. Nothing writes them any
// more: this is only what is read to bring those chats along. One shape decodes every version there was, since later
// ones only added fields, each optional here.

const finite = Schema.Number.pipe(Schema.finite())
const envelope = { time: Millis }

const Settings = Schema.Struct({
  temperature: optional(finite),
  maxOutputTokens: optional(Schema.Int),
  topP: optional(finite),
  topK: optional(Schema.Int),
  minP: optional(finite),
  repetitionPenalty: optional(finite),
  presencePenalty: optional(finite),
  frequencyPenalty: optional(finite),
  seed: optional(Schema.Int),
  stop: Schema.Array(Schema.String),
})

const AttachmentId = Schema.NonEmptyString
export const Attachment = Schema.Union(
  tagged("image", { image: Schema.Struct({
    id: AttachmentId,
    name: Schema.String,
    mediaType: Schema.String,
    bytes: Schema.NonNegativeInt,
    width: Schema.NonNegativeInt,
    height: Schema.NonNegativeInt,
  }) }),
  tagged("text_file", { id: AttachmentId, name: Schema.String, bytes: Schema.NonNegativeInt, truncated: Schema.Boolean }),
  tagged("file", { id: AttachmentId, name: Schema.String, mediaType: Schema.String, bytes: Schema.NonNegativeInt, truncated: Schema.Boolean }),
)
export type Attachment = typeof Attachment.Type

export const attachmentId = (attachment: Attachment) => attachment._tag === "image" ? attachment.image.id : attachment.id

export const EarlierChatEvent = Schema.Union(
  tagged("message_sent", {
    ...envelope,
    messageId: MessageId,
    text: Schema.String,
    attachments: Schema.optionalWith(Schema.Array(Attachment), { default: () => [] }),
  }),
  tagged("response_started", {
    ...envelope,
    responseId: MessageId,
    /** The response this one was tried again for, which it takes the place of. */
    replaces: optional(MessageId),
    model: ServingModelId,
    reasoningEffort: optional(Schema.String),
    settings: Settings,
  }),
  tagged("response_output", {
    ...envelope,
    responseId: MessageId,
    part: Schema.Literal("text", "reasoning"),
    deltas: Schema.NonEmptyArray(Schema.String),
    /** When each delta arrived, in milliseconds after `time`. */
    at: Schema.NonEmptyArray(Schema.NonNegativeInt),
  }),
  tagged("tool_requested", { ...envelope, responseId: MessageId, callId: Schema.String, tool: Schema.String, arguments: Schema.String }),
  tagged("tool_ended", {
    ...envelope,
    responseId: MessageId,
    callId: Schema.String,
    outcome: Schema.Union(
      tagged("succeeded", { summary: Schema.String }),
      tagged("failed", { message: Schema.String }),
    ),
  }),
  tagged("response_ended", {
    ...envelope,
    responseId: MessageId,
    outcome: Schema.Union(
      tagged("finished", { finishReason: Schema.String }),
      tagged("failed", { error: Schema.Union(
        tagged("inference", { code: Schema.String, message: Schema.String }),
        tagged("unreachable", { message: Schema.String }),
        tagged("rejected", { message: Schema.String }),
        tagged("storage", { message: Schema.String }),
        tagged("protocol", { message: Schema.String }),
      ) }),
      tagged("stopped", { by: Schema.Literal("user", "shutdown") }),
    ),
    usage: optional(Schema.Struct({
      promptTokens: Schema.NonNegativeInt,
      cachedTokens: Schema.NonNegativeInt,
      completionTokens: Schema.NonNegativeInt,
      draftTokens: optional(Schema.NonNegativeInt),
      draftAcceptedTokens: optional(Schema.NonNegativeInt),
    })),
    timings: optional(Schema.Struct({ promptMs: finite, predictedMs: finite, timeToFirstTokenMs: finite })),
  }),
)
export type EarlierChatEvent = typeof EarlierChatEvent.Type
export type EarlierResponseEnded = Extract<EarlierChatEvent, { readonly _tag: "response_ended" }>
