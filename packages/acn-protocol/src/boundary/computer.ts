import { Rpc } from "@effect/rpc"
import { Schema } from "effect"
import { ComputerViewNotReady, ComputerViewState } from "../schemas/computer-view"
import { MessageId, SessionId } from "../schemas/identifier"
import { replaySafe } from "../transport/recovery"

/**
 * Looking at this computer's windows from a chat. None of these is in `RemoteMagnitudeRpcs`: another
 * device can neither allow a response to look nor learn whether it could.
 */
export const Computer = {
  getComputerView: Rpc.make("GetComputerView", {
    payload: Schema.Struct({}),
    success: ComputerViewState,
  }).pipe(replaySafe),
  /** Downloads the controller, unless it is installed or being downloaded. Progress is read with `GetComputerView`. */
  installComputerView: Rpc.make("InstallComputerView", {
    payload: Schema.Struct({}),
    success: Schema.Struct({}),
  }).pipe(replaySafe),
  /**
   * Lets the answer to one message, named before it is sent, ask to look at the windows. The person at the
   * computer still confirms it in the desktop app before anything is read.
   */
  allowComputerView: Rpc.make("AllowComputerView", {
    payload: Schema.Struct({ sessionId: SessionId.pipe(Schema.maxLength(128)), messageId: MessageId.pipe(Schema.maxLength(128)) }),
    success: Schema.Struct({}),
    error: ComputerViewNotReady,
  }).pipe(replaySafe),
}
