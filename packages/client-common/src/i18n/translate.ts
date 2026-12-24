import { getLanguage } from "./language"
import { korean } from "./korean"

/**
 * A text of the app, by its English. A text that means two things is told apart by a note after `@@`,
 * which is never shown: `Auto@@gpu`. Text missing from the Korean catalog does not compile.
 */
export type Message = keyof typeof korean
type Names<Text extends string> = Text extends `${string}{${infer Name}}${infer Rest}` ? Name | Names<Rest> : never
export type MessageValues<Text extends string, Value> = [Names<Text>] extends [never] ? [] : [values: Readonly<Record<Names<Text>, Value>>]

const english = (message: Message): string => message.replace(/@@.*$/s, "")
const template = (message: Message): string => getLanguage() === "ko" ? korean[message] : english(message)

/** A text in each language, for what must hold room for any of them. */
export const inEveryLanguage = (message: Message): ReadonlyArray<string> => [english(message), korean[message]]

/** The template's text and the values between it, in the order the language puts them. */
export const messageParts = <const Text extends Message, Value>(message: Text, ...[values]: MessageValues<Text, Value>): ReadonlyArray<string | Value> =>
  template(message).split(/(\{\w+\})/).flatMap((part): ReadonlyArray<string | Value> => {
    if (part === "") return []
    const name = /^\{(\w+)\}$/.exec(part)?.[1]
    return name !== undefined && values !== undefined && Object.hasOwn(values, name) ? [(values as Readonly<Record<string, Value>>)[name]!] : [part]
  })

/** The text in the language shown. Call it where the text is shown, never while a module loads: the language isn't known yet. */
export const t = <const Text extends Message>(message: Text, ...values: MessageValues<Text, string | number>): string =>
  messageParts<Text, string | number>(message, ...values).join("")
