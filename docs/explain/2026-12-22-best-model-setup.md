# 코드 해설: 이 PC에 맞는 모델 추천·다운로드·로드

- 작성일: 2026-12-22
- 대상: `inference/catalog/models.json`, `packages/client-common/src/local-models/starting-choices.ts`, `packages/client-common/src/application/session.ts:78-137`, `cli/src/commands/models-setup-runtime.ts`, `web/src/components/models/{onboarding,your-models}.tsx`, `packages/client-common/src/chat/draft.ts:113-122`, `packages/acn/src/recommendations.ts:32-33, 117-128`
- 근거 출처: 이번 세션에서 직접 작성. 기존 추천기에 관한 설명은 코드와 주석에서 확인한 것

## 1. 요약

추천기, 첫 실행 화면, 다운로드 후 자동 로드는 이미 있었다. 빠진 것은 세 가지였다. 이 PC에 맞는 양자화(UD-IQ2_XXS)가 카탈로그에 없었고, 첫 실행 뒤에는 추천 화면을 다시 열 수 없었고, 터미널에서는 추천·다운로드·로드를 따로 실행해야 했다.

그래서 "사양 → 모델" 표를 코드에 새로 넣지 않고 이 세 가지만 채웠다. 추천은 계속 각 PC에서 잰 값으로 정한다. 표를 따로 두면 추천기와 표가 서로 다른 답을 내는 날이 온다.

## 2. 블록 구성

| # | 블록 | 분류 | 위치 |
|---|---|---|---|
| 1 | UD-IQ2_XXS 후보 | 데이터 | `inference/catalog/models.json:470-475` |
| 2 | 시작 모델 고르기 | 상태 전이 | `packages/client-common/src/local-models/starting-choices.ts:18-31` |
| 3 | 온보딩 화면 상태 | 상태 전이 | `packages/client-common/src/application/session.ts:80-137` |
| 4 | CLI 진행 대기 | 오류 경로 | `cli/src/commands/models-setup-runtime.ts:38-64` |
| 5 | CLI setup 순서 | 진입점/계약 | `cli/src/commands/models-setup-runtime.ts:134-160` |
| 6 | 채팅 기본 지시문 | 데이터 | `packages/client-common/src/chat/draft.ts:113-122` |
| 7 | 여유가 있으면 더 정밀하게 | 상태 전이 | `packages/acn/src/recommendations.ts:32-33, 117-128` |

## 3. 블록별 해설

### 블록 1 — UD-IQ2_XXS 후보 [데이터]

[inference/catalog/models.json:470](../../inference/catalog/models.json)

```json
"variantId": "gguf:iq2-xxs",
"format": "UD-IQ2_XXS",
"variantLabel": "IQ2_XXS",
"quantizationAware": false
```

- **역할**: Qwen4 35B-A3B의 선택지에 가장 작은 unsloth 양자화를 더한다.
- **왜 이 방식인가**: 추천기는 초당 20토큰을 넘는 3~4비트가 있으면 그것을 고르고(블록 7), 없으면 10토큰을 넘는 양자화 중에서 ISTA 2비트, NVFP4, 그 밖의 2비트 순으로 고른다. 이 항목은 그 순서의 세 번째라, 앞의 후보가 모두 느린 PC에서만 뽑힌다. 더 좋은 PC의 추천은 바뀌지 않는다.
- **버린 대안**: Qwen3.8-27B IQ2_XS와 Inkling IQ2_S도 넣을 수 있었지만, 더 큰 PC의 선택이 낮은 품질로 옮겨 갈 수 있어 뺐다. Qwen3.5-9B 같은 새 모델은 카탈로그가 요구하는 지능 점수의 출처가 없어 넣지 않았다.
- **엣지 케이스 / 실패 경로**: `variantLabel`은 모델 안에서 겹치면 안 된다. ISTA가 이미 `IQ2`를 쓰고 있어 같은 이름을 넣으면 엔진 빌드가 `invalid or duplicate catalog declaration`으로 멈춘다.
- **수정 시 주의**: `models.lock.json`의 unsloth 리비전도 함께 올렸다. 같은 저장소의 Q6·Q8 첫 조각도 새 리비전을 가리킨다.

### 블록 2 — 시작 모델 고르기 [상태 전이]

[packages/client-common/src/local-models/starting-choices.ts:18](../../packages/client-common/src/local-models/starting-choices.ts)

```ts
const fast = candidates.filter((candidate) => read(candidate).meetsTarget)
if (fast.length > 0) return { choices: fast.slice(0, MAXIMUM_CHOICES), speedUnknown: false }
// ... (4 lines)
return { choices: candidates.slice(0, MAXIMUM_CHOICES), speedUnknown: candidates.length > 0 }
```

- **역할**: 추천 목록에서 처음 권할 모델을 최대 3개 고른다.
- **왜 이 방식인가**: 원래 웹 온보딩 안에 있던 규칙이다. CLI가 `recommend`의 1위를 그대로 받으면, 10토큰을 넘는 모델이 없는 PC에서 앱과 CLI가 서로 다른 모델을 권한다. 그래서 규칙을 공용 패키지로 옮기고 양쪽이 같은 함수를 부른다.
- **버린 대안**: 서비스의 추천 순서 자체를 바꾸는 방법. `models recommend`는 똑똑한 순으로 보여 주는 목록이라 뜻이 달라진다.
- **수정 시 주의**: 입력은 메모리에 들어가고 디스크 여유가 있으며 측정이 끝난 후보라고 가정한다. 거르는 일은 호출하는 쪽 몫이다.

### 블록 3 — 온보딩 화면 상태 [상태 전이]

[packages/client-common/src/application/session.ts:83](../../packages/client-common/src/application/session.ts)

```ts
const onboardingView = Atom.keepAlive(Atom.make<"Unanswered" | "FirstRun" | "Reopened" | "Dismissed">("Unanswered"))
// ... (40 lines)
const unchanged = registry.get(onboardingView) === "Reopened" && destination === undefined && Option.isNone(download)
```

- **역할**: 첫 실행 화면과 다시 연 화면을 한 값으로 관리한다.
- **왜 이 방식인가**: 전에는 `dismissed`와 `shown` 두 불리언이었다. "다시 열림"을 세 번째 불리언으로 더하면 닫혔으면서 다시 열린 상태처럼 있을 수 없는 조합이 생긴다.
- **버린 대안**: 저장된 온보딩 설정을 `Pending`으로 되돌리는 방법. 화면을 열어 둔 채 앱이 꺼지면 다음 실행에 첫 실행 화면이 다시 뜬다.
- **엣지 케이스 / 실패 경로**: 다시 연 화면을 고르지 않고 닫으면 보던 페이지에 남고, 앞서 고른 모델의 다운로드 추적도 유지된다. `unchanged`가 없으면 닫기만 해도 자동 로드가 풀린다.

### 블록 4 — CLI 진행 대기 [오류 경로]

[cli/src/commands/models-setup-runtime.ts:47](../../cli/src/commands/models-setup-runtime.ts)

```ts
const STOPPED_POLLS = 5
// ... (8 lines)
case "Stopped": return stops + 1 >= STOPPED_POLLS
  ? Effect.fail(new ModelCommandError({ message: state.message }))
  : Effect.delay(Effect.suspend(() => next(last, stops + 1)), interval)
```

- **역할**: 끝날 때까지 상태를 읽고, 바뀐 진행 상황만 stderr에 쓴다.
- **왜 이 방식인가**: 요청이 받아들여진 직후에는 서비스 상태가 아직 "설치 안 됨"이나 "내려감"일 수 있다. 처음 본 정지 상태를 실패로 치면 정상 다운로드도 바로 끊긴다. 결과를 stdout에만 쓰는 것은 `--json` 출력을 그대로 파싱할 수 있게 하려는 것이다.
- **버린 대안**: 검토 안 함(이벤트 구독).
- **엣지 케이스 / 실패 경로**: 진짜 실패는 약 5초 늦게 보고된다. 중간에 Waiting이 한 번이라도 나오면 횟수는 0으로 돌아간다. 전체 제한 시간은 없다. 느린 회선의 수십 GB 다운로드와 멈춘 다운로드를 시간으로 구분할 수 없기 때문이다.

### 블록 5 — CLI setup 순서 [진입점/계약]

[cli/src/commands/models-setup-runtime.ts:134](../../cli/src/commands/models-setup-runtime.ts)

```ts
const model = yield* poll(readBestModel(client, country), interval)
// ... (5 lines)
const { outcome } = yield* client.models.syncLocalModel({ modelId, context: Option.none() })
yield* poll(readDownload(client, modelId), interval)
yield* client.models.load({ modelId })
yield* poll(readLoad(client, modelId), interval)
```

- **역할**: 추천, 다운로드, 로드를 한 번에 하고 준비될 때까지 기다린다.
- **왜 이 방식인가**: 모든 양자화를 잰 뒤에 고른다. 측정 도중에 고르면 먼저 끝난 모델이 1위로 보인다. 이미 받은 모델도 `syncLocalModel`을 거치므로 같은 명령을 다시 실행해도 새로 받지 않는다.
- **버린 대안**: 확인 질문. 이 CLI의 명령은 질문하지 않으며 `no-prompt.test.ts`가 이를 검사한다. 대신 고른 모델과 크기를 다운로드 전에 출력한다.
- **엣지 케이스 / 실패 경로**: Ctrl+C는 기다리기만 멈춘다. 다운로드는 서비스가 이어서 한다.

### 블록 6 — 채팅 기본 지시문과 온도 [데이터]

[packages/client-common/src/chat/draft.ts:113](../../packages/client-common/src/chat/draft.ts)

```ts
systemPrompt: [
  "You are a helpful assistant chatting inside Magnitude, an app that runs AI models on the user's hardware.",
  "When the user writes in Korean, reply entirely in natural, fluent Korean. ...",
  // ... (2 lines)
].join(" "),
// ... (1 line)
temperature: 0.5,
```

- **역할**: 새 채팅의 기본 지시문에 한국어 답변 규칙을 넣고 기본 온도를 0.5로 둔다.
- **왜 이 방식인가**: 2비트 모델은 한국어 답변에 한자와 영어를 섞고 초안을 그대로 내보낸다. 앞선 실험에서 효과를 본 문구를 그대로 쓰고, 앱 소개 문장만 앞에 남겼다. 이 기본값은 설정 화면에 보이고 사용자가 고칠 수 있다.
- **버린 대안**: 메시지가 한국어인지 판별해 그때만 붙이는 방법. 대화 도중 시스템 지시가 바뀌면 앞부분 캐시가 깨져 처음부터 다시 읽어야 한다. 조건은 문장 안의 "When the user writes in Korean"이 맡는다.
- **엣지 케이스 / 실패 경로**: 지시를 넣어도 완전히 막지는 못한다. 확인 중 "time을"이 섞이고 고쳐 쓴 답이 이어진 경우가 한 번 있었다. 새 지시문을 넣고 온도만 바꿔 API로 비교했을 때(Qwen4 UD-IQ2_XXS, 한국어 질문 8개) 한자·가나·영어 등이 섞인 답은 추론 강도 Low에서 온도 1이 32개 중 27개, 0.7이 15개, 0.5가 8개, 0.3이 5개였고, High에서는 16개 중 온도 1이 11개, 0.5가 2개, 0.3이 3개였다. 0.5와 0.3의 차이는 이 표본으로 구분되지 않는다. 그래서 엔진 기본값 1에서 덜 벗어나는 0.5를 골랐다. 다른 모델과 다른 언어는 재지 않았다.
- **이후 변경**: 한자와 가나는 이제 지시에만 기대지 않고 생성 단계에서 막는다([한국어 답변에서 한자 막기](2026-12-23-korean-scripts.md)).
- **수정 시 주의**: 앱 채팅에만 적용된다. 연결된 에이전트는 자기 지시문을 보낸다. 설정을 따로 저장한 모델과 기존 채팅도 바뀌지 않는다. 온도는 언어와 모델을 가리지 않고 새 채팅 전체에 적용된다.

### 블록 7 — 여유가 있으면 더 정밀하게 [상태 전이]

[packages/acn/src/recommendations.ts:117](../../packages/acn/src/recommendations.ts)

```ts
const comfortable = Array.sort(rungs.filter((candidate) => reaches(candidate, COMFORTABLE_TOKENS_PER_SECOND)), byTier)
return Array.findFirst(comfortable, ({ quant }) => isFourBit(quant.name)).pipe(
  Option.orElse(() => Array.findFirst(comfortable, ({ quant }) => isThreeBit(quant.name))),
)
```

- **역할**: 초당 20토큰을 넘는 4비트, 없으면 3비트를 고른다. 둘 다 없으면 전과 같은 순서로 돌아간다.
- **왜 이 방식인가**: 전에는 10토큰만 넘으면 ISTA 2비트가 항상 먼저였다. 그래서 24GB GPU에서도 Qwen3.8 27B의 4비트(32토큰) 대신 2비트(36토큰)를 권했다. 기준을 목표의 두 배로 둔 것은 속도가 추정치라 크게 빗나가도 10토큰을 지키게 하려는 것이다. 4비트에서 멈추는 것은 그 위로는 얻는 품질보다 속도, 메모리, 디스크 비용이 크다고 봤기 때문이다. 품질을 직접 재지는 않았다.
- **버린 대안**: 기준 15와 30. 저장해 둔 23개 사양의 측정값으로 비교했다. 15는 Qwen3.8 Flash Next를 24~48GB GPU에서 16~18토큰까지 늦춘다. 30은 48GB GPU에서도 Flash Next를 2비트에 묶어 둔다.
- **엣지 케이스 / 실패 경로**: 2비트가 훨씬 빨라도 4비트가 20토큰을 넘으면 4비트를 고른다. 8GB/64GB의 Qwen4는 53토큰에서 25토큰이 된다. 디스크가 모자란 4비트는 후보에서 먼저 빠지므로 3비트나 2비트로 내려간다.
- **수정 시 주의**: 모델 사이의 순위는 그대로다. 어떤 양자화를 골라도 10토큰은 넘기 때문이다. 기준을 바꾸면 `docs/hardware.mdx`의 표와 `cli/src/agent-docs/topics/recommendations.md`도 고쳐야 한다.

## 4. 전체를 관통하는 결정

- 사양별 표는 `docs/hardware.mdx`에만 두고 코드가 읽지 않는다. 표는 참고용이고 결정은 추천기가 한다.

## 5. 해설 중 발견한 문제

- [ ] 이번 변경과 별개로 `magnitude-service-models`의 `every_registered_target_architecture_belongs_to_exactly_one_family` 테스트가 실패한다. 앞서 추가한 `raon1` 구조가 어느 카탈로그 계열에도 등록되지 않았다.

## 6. 열린 질문

- [ ] `docs/hardware.mdx`의 표는 이 PC(RTX 4060, RAM 16GB)에서 메모리 용량만 바꿔 추천기를 돌린 시뮬레이션이다. 규칙을 바꾼 뒤의 표는 그때 저장한 측정값에 새 규칙을 적용해 계산했다. 8GB/16GB 외의 사양은 해당 PC에서 `magnitude models recommend`로 확인해야 하고, Mac, AMD·Intel GPU, GPU가 없는 PC는 다루지 않았다.
