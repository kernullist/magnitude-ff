import { Schema } from "effect"
import { tagged } from "./codec"

// Looking at this computer's windows from a chat: whether it can be done here, and the NVIDIA
// controller that does it, which is downloaded only once the user agrees to it.

export const ComputerViewUnavailableReason = Schema.Literal("unsupported_system", "desktop_app_required")
export type ComputerViewUnavailableReason = typeof ComputerViewUnavailableReason.Type

/** What is downloaded, from where: shown before the user agrees to it. */
export const ComputerViewPackage = Schema.Struct({
  name: Schema.String,
  version: Schema.String,
  publisher: Schema.String,
  source: Schema.String,
  bytes: Schema.NonNegativeInt,
})
export type ComputerViewPackage = typeof ComputerViewPackage.Type

export const ComputerViewState = Schema.Union(
  tagged("unavailable", { reason: ComputerViewUnavailableReason }),
  tagged("not_installed", { package: ComputerViewPackage, failure: Schema.optionalWith(Schema.String, { as: "Option", exact: true }) }),
  tagged("installing", { package: ComputerViewPackage, completedBytes: Schema.NonNegativeInt }),
  tagged("ready", {}),
)
export type ComputerViewState = typeof ComputerViewState.Type

/** A response could not be allowed to look at the computer: the controller is not ready here. */
export class ComputerViewNotReady extends Schema.TaggedError<ComputerViewNotReady>()("ComputerViewNotReady", {}) {
  get message() {
    return "Looking at your windows isn’t available right now. Turn it off to send this message without it."
  }
}
