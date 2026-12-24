import { Fragment, type ReactNode } from "react"
import { messageParts, type Message, type MessageValues } from "@magnitudedev/client-common"

/** `t` for text with elements in it: `rich("Open {settings} to change it.", { settings: <Link/> })`. */
export const rich = <const Text extends Message>(message: Text, ...values: MessageValues<Text, ReactNode>): ReactNode =>
  messageParts<Text, ReactNode>(message, ...values).map((part, index) => <Fragment key={index}>{part}</Fragment>)
