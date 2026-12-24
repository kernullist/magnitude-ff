import { type ChatMessage, KOREAN_REPLY_RULES } from "@magnitudedev/acn-protocol"
import type * as Native from "@magnitudedev/icn-protocol/schemas"

const HANGUL = /\p{Script=Hangul}/u
const FOREIGN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u

// Words that may call for Chinese characters or kana in the answer. Matching one by mistake costs little: the
// reply is then only asked, not made, to stay in Korean. Missing one leaves the model unable to answer.
const MAY_NEED_FOREIGN = new RegExp(
  [
    "한자", "한문", "중국", "중문", "대만", "홍콩", "간체", "번체", "병음", "부수", "획수", "천자문", "성어", "어원", "작명",
    "한중", "한일", "음독", "훈독", "동음이의", "옥편", "지방 ?[쓰써양]", "제사", "축문", "입춘", "봉투", "훈음", "원제",
    // Not "일어나다", "일어서다" and their forms.
    "일본", "일문", "일어(?![나난날남납났낫낸낼서선설섭섰])", "일어나 [영한중]", "일어 ?(?:선생|서적)", "히라가나", "[가카]타카나", "(?:^|\\s)가나(?:[로를]|\\s|$)", "번역", "통역", "외국어", "다국어", "언어로", "여러 언어", "각국", "나라 ?[말글]", "현지", "원어", "원문", "표기", "유니코드", "광[동둥]어", "로케일",
    // Some are drawn with kana.
    "이모티콘", "카오모지",
    "chinese", "mandarin", "cantonese", "japanese", "hanja", "hanzi", "kanji", "kana", "hiragana", "cjk", "etymolog", "translat", "language", "unicode", "jlpt", "hsk", "locale", "i18n", "kaomoji", "(?<![a-z])(?:ja|zh)(?![a-z])",
  ].join("|"),
  "i",
)

// What in a file or window asks for them. Narrower, as these are long and may name a country in passing.
const ASKS_FOR_FOREIGN = /한자|한문|훈음|일본어|중국어|히라가나|[가카]타카나|번역|chinese|japanese|hanja|kanji|translat/i

/**
 * The writing systems a reply must not use: Chinese characters and kana, in a conversation held in Korean under
 * instructions that forbid them. Small quants write them into Korean sentences even when told not to. None when
 * the person may want them, having written some, named a language that uses them, or shown something that holds them.
 *
 * `shown` is everything else the model reads for the person: files they attached, by name and text, and windows
 * it looked at.
 */
export const scriptsToSuppress = (
  history: ReadonlyArray<ChatMessage>,
  systemPrompt: string,
  shown: ReadonlyArray<string>,
): ReadonlyArray<Native.ScriptRequestEncoded> => {
  if (!KOREAN_REPLY_RULES.some((rule) => systemPrompt.includes(rule))) return []
  // Composed, as the words above are: text copied from a Mac may spell a syllable out.
  const messages = history.flatMap((message) => message._tag === "user" ? [{ ...message, text: message.text.normalize("NFC") }] : [])
  if (!messages.some(({ text }) => HANGUL.test(text))) return []
  // The writing in a picture can't be checked.
  if (messages.some(({ attachments }) => attachments.some(({ _tag }) => _tag === "image"))) return []
  if (messages.some(({ text }) => FOREIGN.test(text) || MAY_NEED_FOREIGN.test(text))) return []
  // The person's own instructions, beyond the rule, may ask for them too.
  const others = KOREAN_REPLY_RULES.reduce((rest, rule) => rest.replaceAll(rule, ""), systemPrompt).normalize("NFC")
  if (FOREIGN.test(others) || MAY_NEED_FOREIGN.test(others)) return []
  // What a window showed is not kept, only what an earlier response wrote of it, which may be asked about again.
  const looked = history.flatMap((message) =>
    message._tag === "assistant" && message.content.some(({ _tag }) => _tag === "tool")
      ? message.content.map((part) => part._tag === "tool" ? part.arguments : part.text)
      : [])
  if (looked.some((text) => FOREIGN.test(text))) return []
  return shown.some((text) => FOREIGN.test(text) || ASKS_FOR_FOREIGN.test(text.normalize("NFC"))) ? [] : ["han", "kana"]
}
