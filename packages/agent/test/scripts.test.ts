import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BunContext } from "@effect/platform-bun"
import { Effect, Option, Schema } from "effect"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { AgentEvent, type StoredFile, type UserPart } from "@magnitudedev/acn-protocol/schemas/agent-event"
import { BlobId, MessageId, StepId, ToolCallId } from "@magnitudedev/acn-protocol/schemas/identifier"
import { ServingModelId } from "@magnitudedev/acn-protocol/schemas/serving-usage"
import type { WindowEntry, WindowState } from "../src/projections/window"
import { KOREAN_REPLY_RULE } from "../src/prompt"
import { buildRequest } from "../src/request"

const model = ServingModelId.make("m")
const { params } = Schema.decodeUnknownSync(Schema.typeSchema(Schema.Struct({ params: Schema.Unknown })))({
  params: Object.fromEntries(["reasoningEffort", "temperature", "maxOutputTokens", "topP", "topK", "minP", "repetitionPenalty", "presencePenalty", "frequencyPenalty", "seed", "stop"].map((key) => [key, Option.none()])),
}) as { params: Extract<AgentEvent, { _tag: "step_started" }>["params"] }

let directory = ""
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "magnitude-scripts-"))
  await mkdir(join(directory, "blobs"))
})
afterAll(() => rm(directory, { recursive: true, force: true }))

let files = 0
const attached = async (name: string, text: string, mediaType = "text/plain"): Promise<UserPart> => {
  const file: StoredFile = {
    id: BlobId.make(`blob-${++files}`), mediaType, bytes: Buffer.byteLength(text), name: Option.some(name),
    width: Option.none(), height: Option.none(), durationMs: Option.none(), truncated: Option.none(),
  }
  await writeFile(join(directory, "blobs", file.id), text)
  return { _tag: "file", file }
}

const asked = (text: string, ...parts: ReadonlyArray<UserPart>): WindowEntry =>
  ({ _tag: "user", messageId: MessageId.make(`m-${++files}`), parts: [{ _tag: "text", text }, ...parts] })
const answered = (text: string, tool = false): WindowEntry => ({
  _tag: "assistant", stepId: StepId.make(`s-${++files}`), model, reasoning: "", text,
  toolCalls: tool ? [{ callId: ToolCallId.make("c"), name: "read", input: "{}" }] : [],
})
const result = (text: string): WindowEntry => ({
  _tag: "tool", stepId: StepId.make("s"), callId: ToolCallId.make("c"), name: "read", input: "{}", started: true,
  outcome: { _tag: "completed", details: Option.none(), content: [{ _tag: "text", text, saved: Option.none(), truncated: Option.none() }] },
})

const build = (entries: ReadonlyArray<WindowEntry>, mode: WindowState["mode"] = "chat", tools = true) => Effect.runPromise(buildRequest({
  host: { workingDirectory: "/home/sam", os: "macOS", shell: "zsh", date: "2026-12-24" },
  toolsJson: JSON.stringify([{ type: "function", function: { name: "read", description: "", parameters: { type: "object", properties: {} } } }]),
  model, capabilities: { vision: true, tools, reasoning: false, contextLength: Option.some(32768) }, params,
  window: {
    mode, entries, pending: [], step: Option.none(), openCalls: [], summary: Option.none(), promptTokens: Option.none(),
    tokensSinceReport: 0, stepResultTokens: 0, note: Option.none(), forcedCompaction: false, summarizing: Option.none(),
  },
  sessionDirectory: directory, extra: [], tools: true,
}).pipe(Effect.provide(BunContext.layer)))
const suppressed = async (...entries: ReadonlyArray<WindowEntry>) => Option.getOrElse((await build(entries)).suppress_scripts, () => [])

describe("scripts a reply must not use", () => {
  it("forbids Chinese characters and kana in a conversation held in Korean, whatever the model may do", async () => {
    for (const text of ["김치찌개 끓이는 법 알려줘", "아침에 일찍 일어나는 방법은?", "이 버스 시내로 들어가나요?", "지진은 왜 일어납니까?", "일어나 보니 아침이야", "정부의 역할은?", "가나다순으로 정렬해줘", "React로 버튼 만들어줘"]) {
      expect(await suppressed(asked(text)), text).toEqual(["han", "kana"])
    }
    expect(await suppressed(asked("안녕"), asked("ok"))).toEqual(["han", "kana"])
    expect(await suppressed(asked("요약해줘", await attached("a.txt", "회의는 3시")))).toEqual(["han", "kana"])
    for (const mode of ["read_only", "full"] as const) {
      expect(Option.getOrNull((await build([asked("파일 정리해줘")], mode)).suppress_scripts)).toEqual(["han", "kana"])
    }
  })

  it("forbids nothing in another language", async () => {
    expect(await suppressed(asked("How do I cook rice?"))).toEqual([])
    expect(await suppressed(asked("你好"))).toEqual([])
  })

  it("forbids nothing once the person may want them", async () => {
    for (const text of ["안녕하세요를 일본어로 써줘", "내 이름을 한자로 써줘", "일어로 뭐라고 해?", "이 문장 번역해줘", "都가 무슨 뜻이야?", "히라가나 표 보여줘", "translate 해줘", "사자성어 하나 알려줘", "베이징을 현지 표기로 써줘", "인사말을 5개 언어로 알려줘", "hiragana 표 보여줘", "아버지 제사 지방 써줘", "부의 봉투에 뭐라고 써?", "JLPT N3 단어 알려줘", "이 문장 일어나 영어로 바꿔줘", "가나 표 보여줘", "messages_ja.properties 만들어줘", "어깨 으쓱 이모티콘 줘", "한자로 써줘".normalize("NFD")]) {
      expect(await suppressed(asked(text)), text).toEqual([])
    }
    expect(await suppressed(asked("일본어 공부하자"), asked("다음 단어"))).toEqual([])
    expect(await suppressed(asked("요약해줘", await attached("a.txt", "會議 3시")))).toEqual([])
    expect(await suppressed(asked("이 문제 풀어줘", await attached("a.txt", "다음 낱말을 한자로 쓰시오.")))).toEqual([])
    expect(await suppressed(asked("요약해줘", await attached("會議.txt", "회의는 3시")))).toEqual([])
  })

  it("forbids nothing beside a picture, whose writing can't be checked", async () => {
    expect(await suppressed(asked("뭐라고 적혀 있어?", await attached("a.png", "", "image/png")))).toEqual([])
  })

  it("forbids nothing once a tool has shown them, or the model wrote them while using one", async () => {
    expect(await suppressed(asked("이 파일 요약해줘"), answered("", true), result("주문 번호: KX-4471"))).toEqual(["han", "kana"])
    expect(await suppressed(asked("이 파일 요약해줘"), answered("", true), result("東京 날씨"))).toEqual([])
    expect(await suppressed(asked("이 파일 요약해줘"), answered("제목은 東京 날씨입니다.", true), result("지웠음"))).toEqual([])
    // Without a tool, it is the drift this prevents.
    expect(await suppressed(asked("안녕"), answered("東京 날씨입니다."), asked("다시 말해줘"))).toEqual(["han", "kana"])
  })
})

describe("only talking", () => {
  it("offers no tools and says nothing about the computer, keeping the Korean rule in every mode", async () => {
    const request = await build([asked("안녕")])
    expect(Option.isNone(request.tools)).toBe(true)
    expect(request.messages).toHaveLength(2)
    const text = JSON.stringify(request.messages)
    expect(text).toContain("2026-12-24")
    expect(text).not.toContain("/home/sam")
    expect(text).not.toContain("system-reminder")
    for (const mode of ["chat", "read_only", "full"] as const) {
      for (const tools of [true, false]) expect(JSON.stringify((await build([asked("안녕")], mode, tools)).messages[0])).toContain(KOREAN_REPLY_RULE)
    }
  })

  it("tells the model about its tools only what changed since it last had them", async () => {
    const chat: WindowEntry = { _tag: "mode", mode: "chat" }
    const full: WindowEntry = { _tag: "mode", mode: "full" }
    const readOnly: WindowEntry = { _tag: "mode", mode: "read_only" }
    const reminders = async (mode: WindowState["mode"], ...entries: ReadonlyArray<WindowEntry>) =>
      JSON.stringify((await build(entries, mode)).messages).match(/Read-only mode is (?:now )?(?:enabled|disabled)/g) ?? []
    expect(await reminders("chat", readOnly, answered("a"), chat, answered("b"))).toEqual([])
    expect(await reminders("full", chat, answered("a"), full, answered("b"))).toEqual([])
    expect(await reminders("read_only", chat, answered("a"), readOnly, answered("b"))).toEqual(["Read-only mode is now enabled"])
    expect(await reminders("read_only", readOnly, answered("a"), chat, answered("b"), readOnly, answered("c"))).toEqual(["Read-only mode is now enabled"])
    expect(await reminders("full", readOnly, answered("a", true), result("x"), chat, answered("b"), full, answered("c")))
      .toEqual(["Read-only mode is now enabled", "Read-only mode is now disabled"])
  })

  it("puts an attached document's text in the message, since no tool can read it", async () => {
    const pdf = await attached("보고서.pdf", minimalPdf("Quarterly total 4471"), "application/pdf")
    expect(JSON.stringify((await build([asked("요약해줘", pdf)])).messages)).toContain("Quarterly total 4471")
    expect(JSON.stringify((await build([asked("요약해줘", pdf)], "full")).messages)).not.toContain("Quarterly total 4471")
    expect(JSON.stringify((await build([asked("요약해줘", pdf)])).messages)).not.toContain("saved at")
    const zip = await attached("a.zip", "PK", "application/zip")
    expect(JSON.stringify((await build([asked("이거 뭐야", zip)])).messages)).toContain("can't be read in this conversation")
  })
})

describe("documents without a tool to read them", () => {
  it("share half of the context, the newest first, a short one whole", async () => {
    const long = (word: string) => minimalPdf(`${word} `.repeat(9000))
    const first = await attached("first.pdf", long("alpha"), "application/pdf")
    const second = await attached("second.pdf", long("bravo"), "application/pdf")
    const note = await attached("note.pdf", minimalPdf("charlie-4471"), "application/pdf")
    const text = async (...entries: WindowEntry[]) => JSON.stringify((await build(entries)).messages)
    const count = (all: string, word: string) => all.split(word).length - 1
    const together = await text(asked("비교해줘", first, second, note))
    expect(together).toContain("charlie-4471")
    expect(count(together, "alpha")).toBeGreaterThan(1000)
    expect(Math.abs(count(together, "alpha") - count(together, "bravo"))).toBeLessThan(10)
    expect(together.length).toBeLessThan(32768 * 3 / 2 + 5000)
    // A short document added later leaves the earlier one there.
    const later = await text(asked("요약해줘", first), answered("ok"), asked("이건?", note))
    expect(later).toContain("charlie-4471")
    expect(count(later, "alpha")).toBeGreaterThan(1000)
  }, 30_000)
})

/** A PDF of one page holding one line. */
function minimalPdf(line: string): string {
  const stream = `BT /F1 12 Tf 20 100 Td (${line}) Tj ET`
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${300 + line.length * 12} 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>`,
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ]
  let pdf = "%PDF-1.4\n"
  const offsets = objects.map((object, index) => {
    const at = pdf.length
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`
    return at
  })
  const start = pdf.length
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("")}`
  return `${pdf}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`
}
