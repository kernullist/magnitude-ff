import { type ChatMessage, generateAttachmentId, KOREAN_REPLY_RULE, KOREAN_REPLY_RULES } from "@magnitudedev/acn-protocol"
import type { StoredChatAttachment } from "@magnitudedev/storage"
import { Effect, Option } from "effect"
import { describe, expect, it } from "vitest"
import { newId, started } from "./chat.test-support"
import { buildRequest } from "./request"

type Asked = Extract<ChatMessage, { readonly _tag: "user" }>
const attachment = Effect.runSync(generateAttachmentId)
const asked = (text: string, attachments: Asked["attachments"] = []): Asked =>
  ({ _tag: "user", id: newId(), text, time: started(newId(), 0).time, attachments })
const file: Asked["attachments"] = [{ _tag: "text_file", id: attachment, name: "a.txt", bytes: 10, truncated: false }]
const held = (text: string) => new Map<typeof attachment, StoredChatAttachment>([
  [attachment, { id: attachment, mediaType: "text/plain", bytes: Option.none(), text: Option.some(text) }],
])

const instructions = `You are helpful. ${KOREAN_REPLY_RULE}`
const suppressed = async (
  history: ReadonlyArray<ChatMessage>,
  { systemPrompt = instructions, attachments = new Map() }: { systemPrompt?: string; attachments?: ReadonlyMap<typeof attachment, StoredChatAttachment> } = {},
) => {
  const response = started(newId(), 1)
  const request = await Effect.runPromise(buildRequest(history, { ...response, settings: { ...response.settings, systemPrompt } }, { attachments }))
  return Option.getOrElse(request.suppress_scripts, () => [])
}

describe("scripts a reply must not use", () => {
  it("forbids Chinese characters and kana in a conversation held in Korean", async () => {
    for (const text of ["김치찌개 끓이는 법 알려줘", "아침에 일찍 일어나는 방법은?", "이 버스 시내로 들어가나요?", "지진은 왜 일어납니까?", "일어나 보니 아침이야", "정부의 역할은?", "가나다순으로 정렬해줘", "React로 버튼 만들어줘"]) {
      expect(await suppressed([asked(text)]), text).toEqual(["han", "kana"])
    }
    expect(await suppressed([asked("안녕"), asked("ok")])).toEqual(["han", "kana"])
    expect(await suppressed([asked("요약해줘", file)], { attachments: held("회의는 3시") })).toEqual(["han", "kana"])
  })

  it("goes by every wording the instruction has had, which earlier chats keep", async () => {
    expect(KOREAN_REPLY_RULES).toHaveLength(2)
    for (const rule of KOREAN_REPLY_RULES) {
      const systemPrompt = `You are helpful. ${rule} Be brief.`
      expect(await suppressed([asked("김치찌개 끓이는 법 알려줘")], { systemPrompt })).toEqual(["han", "kana"])
      expect(await suppressed([asked("내 이름을 한자로 써줘")], { systemPrompt })).toEqual([])
    }
  })

  it("forbids nothing without the instruction that asks for it, or in another language", async () => {
    expect(await suppressed([asked("김치찌개 끓이는 법 알려줘")], { systemPrompt: "You are helpful." })).toEqual([])
    expect(await suppressed([asked("How do I cook rice?")])).toEqual([])
    expect(await suppressed([asked("你好")])).toEqual([])
  })

  it("forbids nothing once the person may want them", async () => {
    for (const text of ["안녕하세요를 일본어로 써줘", "내 이름을 한자로 써줘", "일어로 뭐라고 해?", "이 문장 번역해줘", "都가 무슨 뜻이야?", "히라가나 표 보여줘", "translate 해줘", "사자성어 하나 알려줘", "베이징을 현지 표기로 써줘", "인사말을 5개 언어로 알려줘", "hiragana 표 보여줘", "아버지 제사 지방 써줘", "부의 봉투에 뭐라고 써?", "JLPT N3 단어 알려줘", "이 문장 일어나 영어로 바꿔줘", "가나 표 보여줘", "messages_ja.properties 만들어줘", "어깨 으쓱 이모티콘 줘", "한자로 써줘".normalize("NFD")]) {
      expect(await suppressed([asked(text)]), text).toEqual([])
    }
    expect(await suppressed([asked("일본어 공부하자"), asked("다음 단어")])).toEqual([])
    expect(await suppressed([asked("요약해줘", file)], { attachments: held("會議 3시") })).toEqual([])
    expect(await suppressed([asked("이 문제 풀어줘", file)], { attachments: held("다음 낱말을 한자로 쓰시오.") })).toEqual([])
    const named: Asked["attachments"] = [{ ...file[0]!, name: "會議.txt" } as Asked["attachments"][number]]
    expect(await suppressed([asked("요약해줘", named)], { attachments: held("회의는 3시") })).toEqual([])
    expect(await suppressed([asked("안녕")], { systemPrompt: `${instructions} 한자를 괄호에 함께 적어라.` })).toEqual([])
  })

  it("forbids nothing beside a picture, whose writing can't be checked", async () => {
    const image: Asked["attachments"] = [{ _tag: "image", image: { id: attachment, name: "a.png", mediaType: "image/png", bytes: 1, width: 1, height: 1 } }]
    expect(await suppressed([asked("뭐라고 적혀 있어?", image)])).toEqual([])
  })

  it("forbids nothing once a window it looked at holds them", async () => {
    const response = { ...started(newId(), 1) }
    const settings = { ...response.settings, systemPrompt: instructions }
    const progress = (shown: string) => ({
      response: { ...response, _tag: "assistant", id: newId(), content: [], settings, end: Option.none(), status: Option.none() } as never,
      results: new Map([["0-a", shown]]),
    })
    const of = async (shown: string) => (await Effect.runPromise(buildRequest([asked("이 창 요약해줘")], { ...response, settings }, { progress: progress(shown) }))).suppress_scripts
    expect(Option.getOrNull(await of("주문 번호: KX-4471"))).toEqual(["han", "kana"])
    expect(Option.isNone(await of("東京 날씨"))).toBe(true)

    // The next response no longer has the window, only what was written of it.
    const earlier = (...content: ReadonlyArray<object>) => ({ ...progress("").response as object, content }) as never
    const look = { _tag: "tool", callId: "0-a", tool: "read_window", arguments: "{}", outcome: Option.none() }
    const wrote = { _tag: "text", text: "제목은 東京 날씨입니다." }
    expect(await suppressed([asked("이 창 요약해줘"), earlier(look, wrote), asked("제목만 다시 말해줘")])).toEqual([])
    // Without a look, it is the drift this prevents.
    expect(await suppressed([asked("안녕"), earlier(wrote), asked("다시 말해줘")])).toEqual(["han", "kana"])
  })
})
