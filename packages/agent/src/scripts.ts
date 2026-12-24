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

/** What a request holds that tells which writing the person may want in the reply. */
export interface Writing {
  /** What the person typed. */
  readonly typed: ReadonlyArray<string>
  /** Everything else the model reads for them: files they attached or it opened, by name and text, and command output. */
  readonly shown: ReadonlyArray<string>
  /** What the model wrote while it used tools, which may repeat what they showed and be asked about again. */
  readonly written: ReadonlyArray<string>
  /** Whether it sees pictures, whose writing can't be checked. */
  readonly images: boolean
}

/**
 * The writing systems a reply must not use: Chinese characters and kana, in a conversation held in Korean, whose
 * instructions forbid them. Small quants write them into Korean sentences even when told not to. None when the person
 * may want them, having written some, named a language that uses them, or shown something that holds them.
 */
export const scriptsToSuppress = ({ typed, shown, written, images }: Writing): ReadonlyArray<Native.ScriptRequestEncoded> => {
  // Composed, as the words above are: text copied from a Mac may spell a syllable out.
  const texts = typed.map((text) => text.normalize("NFC"))
  if (images || !texts.some((text) => HANGUL.test(text))) return []
  if (texts.some((text) => FOREIGN.test(text) || MAY_NEED_FOREIGN.test(text))) return []
  if (written.some((text) => FOREIGN.test(text))) return []
  return shown.some((text) => FOREIGN.test(text) || ASKS_FOR_FOREIGN.test(text.normalize("NFC"))) ? [] : ["han", "kana"]
}
