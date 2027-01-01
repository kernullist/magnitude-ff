import { attention } from "micromark-core-commonmark"
import type { Plugin } from "unified"

const ASTERISK = 42
/** Scripts written without a space between a word and what follows it. */
const unspaced = /^[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]$/u
const mark = /^[\p{P}\p{S}]$/u
const matches = (pattern: RegExp, code: number | null) => code !== null && code > 0 && pattern.test(String.fromCharCode(code))

/**
 * Markdown's own emphasis, which also opens and closes where a mark meets Korean, Chinese or Japanese. Its rule
 * expects a space or a mark after `**"Allow"**`, but Korean attaches a particle there (`**"허용"**을`), and the
 * asterisks would show.
 */
const unspacedEmphasis: typeof attention = {
  ...attention,
  tokenize(effects, ok, nok) {
    const before = this.previous
    let sequence: ReturnType<typeof effects.exit> | undefined
    const start = attention.tokenize.call(this, {
      ...effects,
      exit: (type) => sequence = effects.exit(type),
    }, (after) => {
      if (sequence && matches(mark, before) && matches(unspaced, after)) sequence._close = true
      if (sequence && matches(unspaced, before) && matches(mark, after)) sequence._open = true
      return ok(after)
    }, nok)
    return start
  },
}

/** Only for asterisks: an underscore inside a word is usually part of a name. */
export const remarkUnspacedEmphasis: Plugin = function () {
  const data = this.data() as { micromarkExtensions?: unknown[] }
  const extensions = data.micromarkExtensions ??= []
  extensions.push({ text: { [ASTERISK]: unspacedEmphasis } })
}
