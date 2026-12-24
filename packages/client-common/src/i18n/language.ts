import type { LanguagePreference } from "@magnitudedev/sdk/desktop-host"

/** The languages the app's own text is written in. */
export type Language = Exclude<LanguagePreference, "system">

const listeners = new Set<() => void>()
let preference: LanguagePreference = "system"
/** The language tag of the system the app is shown on; English until it is known, as in the CLI. */
let systemTag = "en"

const written = (tag: string): Language => /^ko\b/i.test(tag) ? "ko" : "en"

export const getLanguagePreference = (): LanguagePreference => preference
export const getLanguage = (): Language => preference === "system" ? written(systemTag) : preference

/** What dates and numbers are formatted for: the system's own conventions, unless its language isn't the one shown. */
export const formattingLocale = (): string | undefined => getLanguage() === written(systemTag) ? undefined : getLanguage()

const publish = (): void => { for (const listener of [...listeners]) listener() }

/** Set as soon as the system's language can be read, for text needed before the preference is. */
export const setSystemLanguage = (tag: string): void => {
  systemTag = tag
  publish()
}
/** Set once at startup, before any text is made. */
export const initializeLanguage = (initial: LanguagePreference, system: string): void => {
  preference = initial
  systemTag = system
  publish()
}
export const setLanguagePreference = (next: LanguagePreference): void => {
  if (preference === next) return
  preference = next
  publish()
}
export const subscribeLanguage = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
