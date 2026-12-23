# 코드 해설: 채팅에서 내 창 읽기

- 작성일: 2026-12-23
- 대상: `packages/acn/src/computer/*.ts`, `packages/acn/src/chat/{generation,request,service}.ts`, `packages/acn-protocol/src/{boundary/computer,schemas/computer-view,schemas/session-event}.ts`, `desktop/src/computer-view-consent.ts`, `web/src/components/chat/computer-view.tsx`
- 관련 문서: [design/computer-control.md](../../design/computer-control.md)
- 근거 출처: 이번 세션에서 직접 작성. NOCA의 동작은 v0.0.1 소스와 실제 실행으로 확인한 것

## 1. 요약

채팅 응답 하나가 이 PC의 창 목록과 창 속 글을 읽을 수 있게 한다. 클릭이나 입력은 할 수 없다.

구조를 정한 제약은 두 가지다. 첫째, 같은 PC의 브라우저로도 Magnitude 화면을 열 수 있어서 웹에서 오는 "허용"은 사람의 동의로 볼 수 없다. 둘째, 창에는 메일이나 문서가 그대로 보이므로 읽은 내용을 기록에 남기면 안 된다. 그래서 허용(웹)과 확인(데스크톱 앱)을 나눴고, 읽은 내용은 응답이 도는 동안 메모리에만 둔다.

## 2. 블록 구성

| # | 블록 | 분류 | 위치 |
|---|---|---|---|
| 1 | 허용과 확인 | 신뢰 경계 | `packages/acn/src/computer/view.ts`, `desktop/src/computer-view-consent.ts` |
| 2 | 제어 서비스의 수명 | 자원 수명 | `packages/acn/src/computer/{controller,view}.ts`, `packages/acn/src/chat/generation.ts` |
| 3 | 모델에게 보이는 것 | 신뢰 경계 | `packages/acn/src/computer/screen.ts:34-250` |
| 4 | 도구 반복 | 상태 전이 | `packages/acn/src/chat/generation.ts:313-372` |
| 5 | 기록과 다음 요청 | 상태 전이 | `packages/acn/src/chat/request.ts:61-96, 162-180`, `session-event.ts` |
| 6 | 터미널은 끝에서부터 | 플랫폼 분기 | `packages/acn/src/computer/terminal.ts` |

## 3. 블록별 해설

### 블록 1 — 허용과 확인 [신뢰 경계]

[packages/acn/src/computer/view.ts:127](../../packages/acn/src/computer/view.ts)

```ts
const taken = yield* Effect.uninterruptible(Effect.tap(
  Ref.modify(busy, (held) => [!held, true] as const),
  (mine) => mine ? Effect.addFinalizer(() => Ref.set(busy, false)).pipe(Effect.provideService(Scope.Scope, scope)) : Effect.void,
))
if (!taken) return Either.left(/* ... */)
return Option.match(yield* host.confirm, { /* ... */ })
```

- **역할**: 응답이 창을 읽어도 되는지 정한다.
- **왜 이 방식인가**: 전송 요청에 "창 보기" 칸을 넣으면 원격 기기도 그 칸을 채울 수 있다. 응답 ID를 먼저 허용하는 RPC를 따로 두고 원격 RPC 목록에서 빼면, 원격에서는 요청할 방법 자체가 없다. 허용은 채팅과 응답 ID를 함께 묶고, 응답이 시작되면 없앤다. 채팅을 지우고 같은 ID로 다시 만들어도 쓸 수 없게 하려는 것이다. 확인은 RPC가 아니라 데스크톱 앱과의 전용 파이프로 받으므로 어떤 웹 페이지도 대신 답할 수 없다.
- **버린 대안**: 앱 화면 안에 확인 창을 띄우는 방법. 같은 화면이 브라우저에서도 열리므로 버렸다. 그래서 이 한 곳만 운영체제의 대화 상자를 쓴다(`web/src/no-native-dialogs.test.ts`에 예외로 적었다).
- **엣지 케이스 / 실패 경로**: 확인은 첫 도구 호출 때 한 번만 묻는다. 모델이 창을 볼 필요가 없으면 아무것도 묻지 않는다. 응답을 멈추면 질문 창도 닫힌다. 5분 동안 답이 없으면 거절로 본다. 앱이 종료를 시작하면 질문과 읽기를 바로 끊고 응답을 "종료로 중단됨"으로 끝낸다. 처음에는 종료 대기 30초 동안 다음 읽기가 계속 시작됐다.
- **수정 시 주의**: `boundary/computer.ts`의 RPC를 `RemoteMagnitudeRpcs`에 넣으면 이 구조가 무너진다. `acn.test.ts`가 이를 막는다.

### 블록 2 — 제어 서비스의 수명 [자원 수명]

[packages/acn/src/computer/view.ts](../../packages/acn/src/computer/view.ts), [packages/acn/src/chat/generation.ts](../../packages/acn/src/chat/generation.ts)

```ts
// These alone: the whole context also holds this layer's scope, and providing that would make
// whatever is started for a response last as long as the service.
const context = Context.pick(FileSystem.FileSystem, Path.Path, HttpClient.HttpClient)(/* ... */)
```

- **역할**: 응답이 처음 창을 볼 때 서비스를 띄우고, 응답이 끝나면 함께 끝낸다.
- **왜 이 방식인가**: Effect의 `Scope`(자원을 언제 정리할지 정하는 값)도 실행 환경의 일부다. 레이어의 환경을 통째로 넘기면 응답의 `Scope`가 레이어 것으로 덮여, 앱을 끌 때까지 프로세스가 쌓인다. 타입에는 드러나지 않는다.
- **버린 대안**: 5분 동안 재사용하는 `RcRef`. 시작이 중단되면 정리하지 않고, 무효화한 뒤에는 다음 서비스를 정리 없이 놓쳤다. 응답마다 약 3초를 더 쓰는 대신 공유 상태를 없앴다.
- **엣지 케이스 / 실패 경로**: 정리는 응답 종료를 기록한 뒤에 한다. 먼저 하면 답이 끝났는데도 화면이 기다리고, 그 사이 누른 "중지"가 완료된 답을 중지로 바꾼다. 강제 종료는 별도 실행 흐름에서 한다. 중단된 흐름 안에서는 10초 제한이 작동하지 않는다.
- **수정 시 주의**: 가짜 서비스로 하는 테스트는 이 수명을 증명하지 못한다. 실제 파일로 `view.windows.test.ts`를 돌려야 한다.

### 블록 3 — 모델에게 보이는 것 [신뢰 경계]

[packages/acn/src/computer/screen.ts:36](../../packages/acn/src/computer/screen.ts)

```ts
export const mayShow = (executable: Option.Option<string>, own: ReadonlyArray<string>): boolean =>
  Option.exists(executable, (path) =>
    !excluded.has(programName(path).toLowerCase()) && !own.some(/* ... */))
// ... (16 lines)
/** Text on one line, quoted, so nothing in it can pass for a line of its own. */
const quoted = (text: string, limit: number) => JSON.stringify(clip(text, limit))
```

- **역할**: 어떤 창을 보여 줄지, 창 속 글을 어떤 모양으로 넘길지 정한다.
- **왜 이 방식인가**: 실행 파일을 모르면 보여 주지 않는다. 관리자 권한 창처럼 확인할 수 없는 것일수록 민감하기 때문이다. 글은 JSON 문자열로 감싼다. 문서에 줄바꿈과 가짜 목록을 넣어도 목록의 한 줄처럼 보이지 않게 하려는 것이다.
- **버린 대안**: 브라우저와 터미널을 통째로 빼는 방법. 처음에는 그렇게 만들었지만 가장 자주 쓰는 창을 못 읽으면 쓸모가 없어, 확인 창에 분명히 적고 포함했다.
- **엣지 케이스 / 실패 경로**: 스토어 앱은 모두 `ApplicationFrameHost.exe`로 보인다. Windows 보안 창과 구분할 수 없어 통째로 뺐고, 그 대가로 계산기나 설정 창도 읽지 못한다. 브라우저는 누가 물어본 뒤에야 페이지 내용을 알려 주기 시작하므로, 본문이 비어 있으면 1초 뒤 한 번 더 읽는다(`lacksPage`).
- **수정 시 주의**: 문서의 글에는 그 안의 글이 모두 들어 있다. 하위 요소의 글을 다시 보여 주지 않는 것은 이 때문이고, 링크와 버튼만 따로 남긴다.

### 블록 4 — 도구 반복 [상태 전이]

[packages/acn/src/chat/generation.ts:351](../../packages/acn/src/chat/generation.ts)

```ts
for (;;) {
  const answerNow = toolTurns >= TOOL_LIMIT || failures >= TOOL_FAILURE_LIMIT
  // ... (10 lines)
  // A turn cut short may hold half a call, so only one that ended by calling tools runs them.
  if (answerNow || !Option.contains(observed.finishReason, "tool_calls") || observed.calls.size === 0) return
  yield* runTools(session)
```

- **역할**: 모델이 도구를 부르면 실행하고 결과를 넘겨 다시 답하게 한다.
- **왜 이 방식인가**: 한도에 닿으면 오류로 끝내지 않고 `tool_choice: "none"`으로 한 번 더 묻는다. 그때까지 읽은 것으로 답할 수 있고, 사용자는 빈 실패 대신 답을 받는다.
- **버린 대안**: `packages/harness`의 도구 반복. 채팅의 이벤트 기록과 중지 처리가 이 파일에 있어서, 가져오면 실행 주체가 둘이 된다.
- **엣지 케이스 / 실패 경로**: 엔진이 호출 ID를 다시 쓸 수 있어 순번을 붙인다. 겹치면 앞의 호출에 결과가 붙는다.
- **수정 시 주의**: 토큰 수와 시간은 모든 차례를 합한다. 한쪽만 마지막 값으로 바꾸면 화면의 속도가 틀린다.

### 블록 5 — 기록과 다음 요청 [상태 전이]

[packages/acn/src/chat/request.ts:92](../../packages/acn/src/chat/request.ts)

```ts
const pastResult = ({ outcome }: ChatToolPart): string =>
  Option.match(outcome, {
    onNone: () => "This was stopped before it finished.",
    onSome: (ended) => ended._tag === "failed" ? ended.message : `${ended.summary}. What it showed is no longer available.`,
  })
```

- **역할**: 지난 응답의 도구 호출을 다음 요청에 요약으로 남긴다.
- **왜 이 방식인가**: 재시작 뒤 이어지는 응답이 없으므로 읽은 내용을 저장할 이유가 없다. 요약에는 프로그램 이름과 개수만 넣고 창 제목은 넣지 않는다.
- **버린 대안**: 첨부 저장소에 두었다가 지우는 방법. 처음 설계였지만, 지우기 전에 앱이 죽으면 내용이 남는다.
- **엣지 케이스 / 실패 경로**: 저장 형식이 버전 3이 되어 이전 버전 앱은 채팅 기록 전체를 열지 못한다.

### 블록 6 — 터미널은 끝에서부터 [플랫폼 분기]

[packages/acn/src/computer/terminal.ts](../../packages/acn/src/computer/terminal.ts)

```powershell
$end.MoveEndpointByRange('Start', $all, 'End')
[void]$end.MoveEndpointByUnit('Start', 'Line', -400)
```

- **역할**: 터미널 창의 마지막 400줄을 읽는다.
- **왜 이 방식인가**: NOCA는 글을 맨 앞부터 65,536자까지만 준다. 터미널은 한 줄을 창 너비만큼 공백으로 채우므로 500줄 남짓이면 한도에 닿고, 정작 보려는 최신 출력이 빠진다. 같은 접근성 정보를 끝에서부터 읽을 수 있는 Windows PowerShell을 쓴다. 모든 Windows에 있고 0.6초 안팎이 걸린다.
- **버린 대안**: 네이티브 모듈에 직접 넣는 방법. 더 빠르겠지만 COM 코드가 늘어난다. 지금 속도로는 필요하지 않다.
- **엣지 케이스 / 실패 경로**: 창 하나로 특정할 수 없거나 실행이 막히면 NOCA가 준 글로 대신한다. 창 제목은 환경 변수로 넘기므로 제목에 명령을 써도 실행되지 않는다.

## 4. 전체를 관통하는 결정

- 실패는 사용자용 문장(`message`)과 모델용 지시(`advice`)로 나눈다. 처음에는 하나였는데, "다시 묻지 말라" 같은 지시가 채팅 화면에 그대로 보였다.
- 새 의존성을 넣지 않았다. 인증서와 ZIP 해제는 필요한 만큼만 직접 썼다. ZIP은 해시를 확인한 파일에만 쓴다.

## 5. 해설 중 발견한 문제

- 없음

## 6. 열린 질문

- [ ] 스마트 앱 컨트롤이 켜진 PC에서 서명 없는 실행 파일이 허용되는가
