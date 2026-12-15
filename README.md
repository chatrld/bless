# bless · 이현우와의 메신저

`https://chatrld.github.io/bless/`

AI 캐릭터와 메신저처럼 대화하는 개인 웹앱이에요. 답장은 GitHub Actions가 Gemini를 불러서 만들고,
`data/` 아래 대화·설정·사진은 전부 **암호화**돼서 저장돼요 (저장소가 공개여도 내용은 못 읽어요).

## 처음 한 번만 하는 설정

1. **GitHub Pages 켜기** — 저장소 **Settings → Pages** → Source: *Deploy from a branch* → Branch: `main` / `(root)` → Save.
   1~2분 뒤 `https://chatrld.github.io/bless/` 가 열려요.
2. **Gemini API 키** — <https://aistudio.google.com> 에 구글 계정으로 로그인 → **Get API key → Create API key** → 복사.
   저장소 **Settings → Secrets and variables → Actions → New repository secret** → 이름 `GEMINI_API_KEY`, 값 = 키.
   (선택) 다른 Google Cloud 프로젝트에서 만든 키를 `GEMINI_API_KEY_2` ~ `_4` 로 더 넣으면 한도가 찼을 때 차례로 써요.
   **(선택) Vertex AI 키 — 구글 클라우드 무료 크레딧으로 Neon 같은 유료 모델 쓰기**
   - <https://console.cloud.google.com> → 무료 체험 시작 (카드 등록 필요, 체험 크레딧 안에서는 자동 결제 안 됨 — 조건은 결제 화면에서 확인)
   - 프로젝트 고르기 → 위 검색창에 **Vertex AI API** → **사용(Enable)**
   - **API 및 서비스 → 사용자 인증 정보 → 사용자 인증 정보 만들기 → API 키** → (가능하면 키 제한: Vertex AI API) → 복사
   - 저장소 Secret 이름 `VERTEX_API_KEY` 로 저장. 있으면 이 키를 **먼저** 쓰고, 막히면 `GEMINI_API_KEY` 로 넘어가요.
   **(선택) Claude 로 답장 받기**
   - <https://platform.claude.com> 가입 → **Billing** 에서 크레딧 충전 (무료 사용량 없음 · 쓴 만큼 차감)
   - **API Keys → Create Key** → 복사 → 저장소 Secret 이름 `ANTHROPIC_API_KEY`
   - 앱 설정 → AI → 모델 칸에 `claude-opus-5-5` (위에서부터 시도하니 Gemini 이름은 지우거나 아래로)
3. **GitHub 토큰** — GitHub 오른쪽 위 프사 → **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**
   - Expiration: 길게 (만료되면 새로 만들어 앱 설정 → 이 기기에서 바꾸기)
   - Repository access: **Only select repositories** → `bless`
   - Repository permissions: **Contents: Read and write**, **Actions: Read and write**
   - Generate → 복사 (다시 안 보여 줘요)
4. **사이트 열기** → 토큰 붙여 넣기 → **새 열쇠 만들기** → 열쇠를 복사해서
   저장소 Secret `VAULT_KEY` 로 저장 + **메모장에 따로 보관** (잃어버리면 대화를 못 열어요).
5. **설정 탭** → 캐릭터 프롬프트 붙여 넣기 · AI → 모델 이름 넣기 (AI Studio 모델 목록에서 복사) → 저장.
6. **채팅**에서 "안녕" 보내 보기 → 1분 안에 답이 오면 성공.

### 아이폰 홈 화면에 추가

Safari로 사이트 열기 → 아래 **공유 버튼(□↑)** → **홈 화면에 추가**. 앱처럼 전체 화면으로 열려요.
(홈 화면 앱과 Safari는 저장 공간이 따로라서, 홈 화면 앱에서 처음 열 때 토큰과 **같은 열쇠**를 한 번 더 넣어야 해요.)

### 알림 (카톡처럼 답장 오면 알림)

아이폰은 **iOS 16.4 이상 · 홈 화면에 추가한 앱**에서만 돼요.

1. 홈 화면 앱 → 설정 → **알림** → **알림 열쇠 만들기** (처음 한 번)
2. 나온 열쇠를 저장소 Secret 이름 `PUSH_PRIVATE_KEY` 로 저장 → **다음**
3. **이 기기 알림 켜기** → 알림 허용 → **시험 알림 보내기** 로 확인
4. 알림에 대화 내용을 안 보이게 하려면 「알림에 내용 보이기」 끄기

알림은 답장 · 선톡 · 편지 · 답글이 올 때 와요.

### 다른 기기

사이트를 열고 토큰 + **같은 열쇠**를 넣으면 돼요.

## 답이 안 올 때

저장소 **Actions** 탭 → `ai` → 빨간 실행 → 로그 맨 아래 메시지:

| 메시지 | 할 일 |
| --- | --- |
| `GEMINI_API_KEY 가 없어요` | 2번 Secret 확인 |
| `VAULT_KEY …` | 4번 열쇠를 Secret `VAULT_KEY` 로 넣었는지 확인 |
| `HTTP 404` | 모델 이름이 틀림 → 설정 → AI → 모델 |
| `HTTP 429` | 무료 한도 다 씀 → 내일 다시, 또는 서브 키 추가 |
| 알림이 안 옴 | Actions 로그의 `[알림]` 줄 확인 · `HTTP 404/410` 이면 앱에서 알림을 껐다 다시 켜기 |
| `VERTEX_API_KEY: HTTP 403` | Vertex AI API 를 켰는지, 결제(무료 체험)가 연결됐는지 확인 |
| `설정 → AI 에 모델 이름을…` | 모델 이름을 넣고 저장 |

## 알아 둘 것

- 답장은 **20초~1분** 걸려요 (GitHub가 대신 AI를 불러요).
- 메시지를 여러 개 이어 보내면, 마지막으로 보낸 뒤 4초 기다렸다가 한 번에 답해요.
- `*OOC: 존댓말로 해*` 처럼 보내면 대화창엔 칩만 보이고, 다음 답부터 AI가 따라요.
- 오늘의 질문: 매일 정한 시각(기본 밤 9시)쯤 질문이 와요. 내가 먼저 답하면 AI의 답과 한마디가 열려요. 지난 질문은 질문 탭에 쌓여요.
- 내 이모티콘: 입력창 ☺ → 추가 로 갖고 있는 이미지(PNG·GIF)를 올리고 이름을 붙이면, 눌러서 보내고 AI도 그 이름을 보고 가끔 보내요. 이미지는 암호화돼서 저장돼요.
- 편지는 하루 한 통 (새벽 5시 전은 전날로 쳐요). 편지에 답장하면 답글이 와요.
- 선톡: 설정 → 선톡 에서 켜면 매시간 확인해서 때가 맞을 때 먼저 연락해요 (하루 최대 · 조용한 시간 · 최소 간격 설정). 날씨·캘린더·전화 기능은 없어요.

## 파일

| 파일 | 하는 일 |
| --- | --- |
| `index.html` · `app.js` · `style.css` | 화면 |
| `core.js` | GitHub 저장소 읽기·쓰기 + 암호화 + AI 실행 |
| `.github/workflows/ai.yml` · `.github/scripts/ai.py` | 답장·편지·답글·기억 만들기 (Actions) |
| `data/` | 암호화된 설정·대화·사진 (앱이 만들어요) |
| `theme/` | 예전 카톡 테마 「기본테마 구버전」(빵키파크) 이미지 (지금 화면은 아이메시지 스타일이라 안 씀) |
