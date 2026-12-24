import { Atom } from "@effect-atom/atom-react"

/** Set at startup when the saved appearance couldn't be read; the window then follows the system. */
export const appearanceReadError = Atom.keepAlive(Atom.make<string | null>(null))
/** Whether the saved language couldn't be read; the window is then in the system's. */
export const languageUnreadable = Atom.keepAlive(Atom.make(false))
