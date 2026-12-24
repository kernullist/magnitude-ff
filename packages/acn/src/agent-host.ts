import { Effect, Layer } from "effect"
import { AgentSkills, InferenceObserver, SessionListObserver } from "@magnitudedev/agent"
import { Session } from "@magnitudedev/acn-protocol"
import { EarlierChats } from "@magnitudedev/storage"
import { AcnChanges } from "./changes"
import { InferenceActivity } from "./inference-activity"
import { ServingUsage, ServingUsageRecord } from "./serving-usage"
import { SkillCatalog } from "./skills/service"

// What ACN gives the agent: each model call counted as inference activity and recorded as serving
// usage, the session list told when it may have changed, and the skills it may start.

export const AgentInferenceObserverLive = Layer.effect(
  InferenceObserver,
  Effect.gen(function* () {
    const activity = yield* InferenceActivity
    const usage = yield* ServingUsage
    return InferenceObserver.of({
      hold: activity.hold,
      record: (call) => usage.record({
        id: ServingUsageRecord.fields.id.make(call.id),
        model: call.model,
        completedAt: call.completedAt,
        input: call.input,
        cached: call.cached,
        output: call.output,
        generationMs: call.generationMs,
        firstTokenMs: call.firstTokenMs,
        complete: call.complete,
      }),
    })
  }),
)

export const AgentSessionListObserverLive = Layer.effect(
  SessionListObserver,
  Effect.map(AcnChanges, (changes) => SessionListObserver.of({ changed: changes.publish({ operation: Session.list._tag }) })),
)

export const AgentSkillsLive = Layer.effect(
  AgentSkills,
  Effect.map(SkillCatalog, (catalog) => AgentSkills.of({ offered: catalog.offered })),
)

/** Brings along the chats kept before 0.3.51, while the service already serves; the list shows them as they arrive. */
export const BringEarlierChatsLive = Layer.scopedDiscard(Effect.gen(function* () {
  const earlier = yield* EarlierChats
  const list = yield* SessionListObserver
  yield* earlier.bring(list.changed).pipe(
    Effect.tap((brought) => brought > 0 ? Effect.logInfo(`Brought along ${brought} earlier chats`) : Effect.void),
    Effect.forkScoped,
  )
}))
