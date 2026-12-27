# Plan: nim-coder 통합 확장 계획 (0단계 완료 → 1~3단계)

## Context
nim-coder의 0단계 필수 수정 4개 항목(TUI 승인 프롬프트, Anthropic 스트리밍 tool_use, 매 턴 세션 저장, edit_file 분리)은 **이미 코드에 완료**되어 있다. 이 계획은 이를 기반으로 1~3단계 확장을 순차적으로 구현하기 위한 통합 설계다. 모든 단계가 공유하는 공통 설계(타입, 설정, 권한 정책, 마스킹)를 먼저 확정해 재작업을 방지한다.

### 확정된 결정
- **승인 모드**: 4단계 — `ask`(기본) | `auto-edit` | `auto` | `bypass`. 기존 `safe`/`all`은 `ask`로 하위 호환 폴백
- **plan 모드**: approvalMode와 **직교하는 별도 boolean** (Shift+Tab: ask→auto-edit→auto→plan→ask 순환, bypass는 순환 제외)
- **규칙 기반 권한**: `config.permissions`의 allow/ask/deny 배열 + 와일드카드 패턴 매칭
- **승인 프롬프트**: y(1회) / n(거부) / a(세션 허용) / p(설정 파일 영구 저장)
- **MCP transport**: stdio만 (Windows npx.cmd 대응). HTTP/SSE는 나중에
- **비전 지원**: 전부 시도 — `supportsVision` 플래그로 모델별 판별, 미지원이면 경고 후 차단
- **구현 순서**: 1→2→3 순차, 각 단계 완료 후 다음

---

## 0단계 점검 결과 (이미 완료)

| 항목 | 상태 | 근거 |
|------|------|------|
| TUI 승인 프롬프트 (y/n/a + diff) | ✅ 완료 | `tui/app.tsx` `pendingApproval` 상태, `needsApproval` 콜백, diff 미리보기 |
| Anthropic 스트리밍 tool_use 조립 | ✅ 완료 | `provider/anthropic.ts` `content_block_start`/`input_json_delta`/`jsonFragments` |
| 매 턴 세션 저장 | ✅ 완료 | `tui/app.tsx` `saveCurrentSession` 3곳 호출, `fsx.ts` atomicWrite |
| edit_file 분리 + CRLF 정규화 | ✅ 완료 | `tools/edit_file.ts` 존재, `normalizeNewlines`/`detectLineEnding`/`atomicWritePreservingNewlines` |

**남은 보강**: 0단계 항목 중 일부는 아래 공통 설계(권한 정책 계층)에 통합되며 리팩터링된다. 기능 자체는 유지.

---

## 공통 설계 (1~3단계가 공유)

### types.ts 재작업

```ts
// 승인 모드 4단계. planMode는 직교 boolean.
export type ApprovalMode = 'ask' | 'auto-edit' | 'auto' | 'bypass';
// ask:       쓰기 도구 + 쓰기성 run_command 매번 확인 (조회 git 자동 허용)
// auto-edit: cwd 내부 write_file/edit_file 자동 승인(컬러 diff 로그), run_command는 확인
// auto:      cwd 내부 쓰기 + 일반 run_command 자동 승인
// bypass:    모든 확인 생략 (Shift+Tab 제외, --dangerously-bypass 또는 /mode bypass)

export interface RuntimeState {
  approvalMode: ApprovalMode;
  planMode: boolean;  // true면 write/spawn(readOnly:false) 완전 차단
}

// 이미지 콘텐츠 블록
export interface ImageBlock {
  type: 'image';
  mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  base64: string;       // 메모리상 base64
  filePath?: string;    // 세션 저장 시 경로만 (base64 미포함)
}

// InternalMessage content를 string | ContentBlock[]로 확장
export type ContentBlock = { type: 'text'; text: string } | ImageBlock;
export interface InternalMessage {
  role: Role;
  content: string | ContentBlock[];
  toolCalls?: ToolCall[];
  toolCallId?: string;
  name?: string;
}

// 도구 메타데이터 확장 (기존 safe 필드 대체)
export interface ToolMetadata {
  readOnly: boolean;   // 읽기 전용 여부
  risk: 'none' | 'low' | 'high';  // 위험도
  source: 'builtin' | 'mcp' | 'hook' | 'custom';  // 출처
}
export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  metadata: ToolMetadata;  // 기존 safe? 제거
  execute: (args: Record<string, unknown>, ctx: ToolContext) => Promise<string>;
}

// HookConfig 타입 명시 (ToolContext가 참조)
export interface HookConfig {
  postEdit?: string[];           // edit_file/write_file 후 실행할 명령
  trustLocalHooks?: boolean;     // 프로젝트 로컬 훅 신뢰 여부
}

// ToolContext에 runtimeState + hooks 추가
export interface ToolContext {
  cwd: string;
  runtimeState: RuntimeState;
  onEvent?: (event: AgentEvent) => void;
  requestApproval?: (req: ApprovalRequest) => Promise<boolean>;
  signal?: AbortSignal;
  undo?: UndoStack;
  subagentPool?: import('./subagent.ts').SubagentPool;
  currentProvider?: string;
  currentModel?: string;
  hooks?: HookConfig;
}
```

**하위 호환**: 기존 `approvalMode: 'safe'|'all'|'auto'`를 받는 코드는 `safe`→`ask`, `all`→`ask`, `auto`→`auto`로 매핑하는 어댑터 함수를 `config.ts`에 둔다.

### config.ts 확장

```ts
export interface NimCoderConfig {
  // ... 기존 필드 유지 ...
  approval: ApprovalMode;              // 'ask' | 'auto-edit' | 'auto' | 'bypass'. 기본 'ask'
  enablePromptCaching?: boolean;       // 기본 true (Anthropic 전용)
  contextWindow?: number;              // 기본 128000

  // 규칙 기반 권한 (와일드카드 패턴)
  permissions?: {
    allow?: string[];  // 예: "run_command(npm test)", "read_file(.env*)", "mcp__server__*"
    ask?: string[];    // 예: "run_command(git push *)"
    deny?: string[];   // 예: "read_file(.env)", "run_command(rm *)"
  };

  hooks?: {
    postEdit?: string[];
    trustLocalHooks?: boolean;
  };
  mcpServers?: Record<string, {
    command: string;
    args?: string[];
    env?: Record<string, string>;
    enabled?: boolean;
    allow?: string[];
    block?: string[];
    timeoutMs?: number;
  }>;
  webFetch?: {
    allowDomains?: string[];
    blockDomains?: string[];
  };
  maxImageBytes?: number;              // 기본 5MB
}
```

**하위 호환 폴백**: `loadConfig`에서 `approval: 'safe'` 또는 `'all'` 값을 읽으면 `'ask'`로 변환하고 경고 로그. 기존 config.json이 그대로 동작.

### 공통 권한/승인 정책 계층 (`permissions.ts` 신규)

모든 도구(내장, spawn_agent, hooks, MCP, web_fetch)가 **하나의 정책 함수**를 통과한다:

```ts
export function evaluatePermission(
  toolName: string,
  args: Record<string, unknown>,
  metadata: ToolMetadata,
  runtimeState: RuntimeState,
  config: NimCoderConfig,
  sessionAutoApproved: Set<string>,  // 'a' 옵션으로 세션 허용된 패턴
  cwd: string
): 'allow' | 'ask' | 'block'
```

**판정 우선순위 (높은 것부터):**

1. **catastrophic denylist** (rm -rf /, rd /s /q C:\, format, mkfs, dd of=/dev/ 등) → `block` — **bypass 포함 무조건 차단, 최우선**
2. **deny 규칙** (`config.permissions.deny` 매칭) → `block` — bypass 포함 차단
3. **plan 모드** (`runtimeState.planMode === true`) → `metadata.readOnly === false`이면 `block` (write_file, edit_file, 쓰기 run_command, spawn_agent readOnly:false)
4. **cwd 외부 쓰기 / 위험 git** → `ask` — **bypass 제외 강제 확인** (reset --hard, push --force, clean -fd, cwd 밖 write/edit)
5. **ask 규칙** (`config.permissions.ask` 매칭) → `ask`
6. **sessionAutoApproved** (`sessionAutoApproved` Set에 패턴 포함) → `allow` — 'a' 옵션으로 세션 허용된 패턴
7. **allow 규칙** (`config.permissions.allow` 매칭) → `allow`
8. **approvalMode 기본 동작**:
   - `ask`: 쓰기 도구 + 쓰기성 run_command → `ask`, readOnly → `allow`
   - `auto-edit`: cwd 내부 write/edit → `allow`(컬러 diff 로그), run_command → `ask`
   - `auto`: cwd 내부 쓰기 + 일반 run_command → `allow`
   - `bypass`: 모든 것 → `allow` (단, 1~4단계는 예외 없음)

**와일드카드 패턴 매칭**:
- `"run_command(npm test)"` — 도구명 + 인자 부분 일치
- `"read_file(.env*)"` — glob 패턴
- `"run_command(git push *)"` — 명령어 패턴
- `"mcp__server__*"` — MCP 도구 네임스페이스 전체

**Shift+Tab 순환**: ask → auto-edit → auto → plan → ask (bypass는 순환 제외)
**bypass 진입**: `--dangerously-bypass` CLI 플래그 또는 `/mode bypass` 명시적 실행 + 상태바 빨간 경고

이 함수는 `agent.ts`의 `executeToolCall`, `subagent.ts`의 spawn, `commands.ts`의 훅 실행, MCP 도구 호출, web_fetch 호출 — **모든 진입점**에서 호출된다. 기존 `tui/app.tsx`의 `needsApproval` 콜백은 이 함수로 대체된다.

### 승인 프롬프트 옵션 확장 (`tui/app.tsx`)

기존 y/n/a에 **p(영구 저장)** 옵션 추가:
- **y** — 1회 허용
- **n** — 거부
- **a** — 이번 세션 동안 해당 패턴 허용 (`sessionAutoApproved` Set에 추가)
- **p** — `config.permissions.allow`에 패턴 영구 저장 후 허용

**시크릿 저장 방지**: `saveConfig()` 호출 시 `permissions` 섹션만 직렬화하고, `providers`의 `apiKeyEnv` 참조는 그대로 두되 **환경변수 실값은 절대 기록하지 않음**. specifically:
- `saveConfig`는 `config.providers`를 그대로 직렬화하되, `apiKeyEnv` 필드(문자열 이름)만 저장 — `process.env` 값은 읽지 않음
- `permissions.allow`에 추가할 패턴은 `toolName` + 인자 요약(예: `run_command(npm test)`, `write_file(src/*.ts)`)만 저장
- 저장 전 `maskSecret()`을 통과시켜 우발적 시크릿 노출 방지 (defense in depth)

패턴 추출: 승인 시점의 `toolName` + 인자 요약을 생성하여 `config.permissions.allow[]`에 push 후 `saveConfig`.

### API 키 마스킹 유틸 (`mask.ts` 신규)

```ts
export function maskSecret(text: string): string
// 패턴: nvapi-[a-zA-Z0-9_-]+, sk-ant-[a-zA-Z0-9_-]+, sk-[a-zA-Z0-9_-]+
// 치환: 앞 6자 + '***' + 뒤 4자
// 적용: /doctor 출력, 에러 메시지, 디버그 로그, 세션 JSON의 provider 설정
```

`commands.ts`의 `/doctor`, `llm.ts`의 에러 핸들러, `config.ts`의 경고 출력에서 사용.

### Windows 호환성 체크리스트

| 항목 | 대응 |
|------|------|
| `npx.cmd` | MCP stdio spawn 시 `process.platform === 'win32'`면 `npx.cmd` 사용 |
| CRLF | `fsx.ts`의 `normalizeNewlines`/`detectLineEnding`/`atomicWritePreservingNewlines` 이미 존재 |
| UTF-8 BOM | stdin 파이프 입력 시 `buffer.toString('utf-8').replace(/^\uFEFF/, '')` |
| Shift+Tab | Ink `useInput`에서 `key.shift && key.tab` 미지원 → **Tab 키와 별도 바인딩** 또는 `Ctrl+P` 폴백 + 안내 문구 |
| `taskkill /T /F` | `run_command.ts`에 이미 구현됨 |

---

## 1단계: 빠른 UX 향상

### 1-A. /plan 모드 + Shift+Tab 순환 + approvalMode 4단계

**파일**: `tui/app.tsx`, `types.ts`, `agent.ts`, `tools/index.ts`, `permissions.ts`

- **Shift+Tab(또는 Ctrl+P 폴백)** 순환: ask → auto-edit → auto → plan → ask
  - bypass는 순환에서 제외 (`--dangerously-bypass` CLI 또는 `/mode bypass`로만 진입)
  - bypass 진입 시 상태바에 **빨간 경고** 표시
- **plan 모드**: `evaluatePermission`이 쓰기 도구를 `block` — 우회 방지
  - 허용: read_file, list_files, grep, think, 읽기 전용 git, readOnly:true 서브 에이전트
  - 차단: write_file, edit_file, 쓰기 run_command, spawn_agent(readOnly:false)
  - 계획 완료 후 TUI에 "Switch to ask/auto-edit/auto mode to execute?" 프롬프트
- **auto-edit 모드**: cwd 내부 write_file/edit_file 자동 승인 + 완료 로그에 컬러 diff 표시, run_command는 확인
- **auto 모드**: cwd 내부 쓰기 + 일반 run_command 자동 승인
- 상태바에 현재 모드 배지 표시 (`ASK` / `AUTO-EDIT` / `AUTO` / `PLAN MODE` / `⚠ BYPASS`)
- Windows Shift+Tab 미지원 시 `Ctrl+P` 대체 + help 문구에 안내

**테스트**: plan 모드 차단, auto-edit 분기(cwd 내부 write 자동 / run_command 확인), bypass Shift+Tab 제외, 레거시 safe/all → ask 폴백

### 1-B. /init — NIM.md 초안 생성

**파일**: `commands.ts` (신규 커맨드), `context.ts` (재사용)

- `.gitignore`, `node_modules`, `.git`, `dist`, `build`, `Library` 등 제외 폴더 반영
- 프로젝트 스택/구조/빌드 명령 분석 → NIM.md 초안 생성
- 기존 NIM.md 존재 시: 덮어쓰기 / 병합 / 취소 선택 프롬프트
- 제외 목록은 `context.ts`의 `IGNORED_DIRS`/`IGNORED_FILES` 재사용

### 1-C. --list-models 및 /models

**파일**: `llm.ts`, `commands.ts`, `provider/openai-compat.ts`, `provider/anthropic.ts`, `index.ts`

- OpenAI 호환: `GET /v1/models` 조회 (이미 `listModels()` 구현됨)
- Anthropic: 미지원/실패 시 프로필 목록으로 폴백
- `--probe` 옵션: 동시성 제한(기본 2) 짧은 테스트 호출로 NIM 가짜 200 검증
- `/models`: 검색 필터 + 번호 선택 즉시 전환
- `/models <query>`: 부분 일치 검색

### 1-D. stdin 파이프 + 비대화형 출력 + bin + 빌드 설정

**파일**: `index.ts`, `package.json`, `tsconfig.json`

- `!process.stdin.isTTY` 감지: stdin UTF-8(BOM 제거) 읽기 + `-p` 프롬프트 결합
- 비대화형 출력: ANSI 이스케이프 제거, 표준 출력만
- `--json` 옵션: 결과를 JSON으로 출력 (스크립팅용)
- **빌드 설정** (`bin.nim-coder` → `./dist/index.js` 동작을 위해):
  - `tsconfig.json`: `noEmit: false`, `outDir: "./dist"`, `declaration: true`, `sourceMap: true` 추가
  - `package.json`: `"build": "tsc"`, `"prepublishOnly": "npm run build"` 스크립트 추가
  - `package.json`: `"files": ["dist/", "README.md", "LICENSE", "config.example.json"]` 배열
  - `src/index.ts` 최상단에 shebang `#!/usr/bin/env node` 유지 (tsx 직접 실행 + dist 빌드 모두 대응)
- README에 `npm link` 안내 추가

### 1-E. 커스텀 슬래시 명령

**파일**: `commands.ts` 확장, `.nim-coder/commands/` 로더

- 로드 우선순위: `.nim-coder/commands/*.md` (프로젝트) → `~/.nim-coder/commands/*.md` (글로벌)
- frontmatter 파싱: `description`, `model`(optional)
- `$ARGUMENTS` 치환: 명령 실행 시 인자를 치환
- **path traversal 차단**: 파일명이 `..` 포함하거나 절대 경로면 거부
- 로딩 실패 시 경고 후 계속

**게이트**: `tsc --noEmit` + 단위 테스트 + `config.example.json`/`README.md` 동기화

---

## 2단계: 안정성·비용 최적화

### 2-A. /compact — 대화 압축

**파일**: `commands.ts`, `context.ts`

- 완결된 턴 경계에서만 압축: `tool_call` ↔ `tool_result` 쌍 **절대 분리 금지**
- 보존: 시스템 프롬프트, NIM.md/CLAUDE.md, 최근 N턴(기본 6), @파일 참조 목록
- 토큰 전후 변화 표시 (estimateTokens 재사용)
- `contextWindow`의 80% 초과 시 **권고만** — 자동 유료 요약 호출 금지
- 압축 방식: 오래된 턴을 "요약 메시지" 1개로 대체

### 2-B. Anthropic 프롬프트 캐싱

**파일**: `provider/anthropic.ts`, `config.ts`, `commands.ts`

- Anthropic 어댑터**에서만**: 시스템 프롬프트 + 마지막 tool 정의에 `cache_control: { type: "ephemeral" }` 적용
- OpenAI/NIM에는 전송 금지 (어댑터 격리)
- `enablePromptCaching` 설정 (기본 true)
- `cache_creation_input_tokens` / `cache_read_input_tokens`를 `/context` 또는 `/cost`에 집계

### 2-C. 다단계 /rewind

**파일**: `undo.ts` 확장, `commands.ts`

- undo.ts를 최근 20~30턴 스냅샷으로 확장 (기존 단일 스택 → 턴별 그룹)
- 실제 수정/생성된 **텍스트 파일만** 저장 (크기 상한 1MB, 바이너리 제외)
- 생성 파일 되돌리기 = 삭제
- 미리보기/확인 프롬프트 제공
- `run_command` 외부 부작용(네트워크, 외부 서비스)은 **자동 원복 불가** 명시

### 2-D. post-edit hooks

**파일**: `config.ts`, `agent.ts`, `tools/` (write_file, edit_file 후 처리)

- edit_file/write_file 성공 후 `config.hooks.postEdit` 명령 실행
- 전역 config 훅: 신뢰 (자동 실행)
- 프로젝트 로컬 훅: 최초 실행 전 사용자 신뢰 확인 프롬프트
- 타임아웃 30초, 출력 상한 16KB, 프로세스 트리 종료(`taskkill /T /F`)
- 연속 실패 3회 시 재시도 중단
- **plan/readOnly 서브 에이전트에서는 스킵**

**게이트**: `tsc --noEmit` + 단위 테스트 + `config.example.json`/`README.md` 동기화

---

## 3단계: 범용 확장

### 3-A. MCP 클라이언트 (stdio)

**파일**: `mcp.ts` 신규, `config.ts`, `tools/index.ts`, `package.json`

- npm 패키지: `@modelcontextprotocol/sdk`
- `config.mcpServers`의 stdio 서버 연결: `command` + `args` spawn
- Windows: `npx.cmd` 대응 (`process.platform === 'win32'` 시)
- 도구 네임스페이스: `mcp__<server>__<tool>` 형태로 병합
- 개별 서버 실패 시 경고 후 계속 (전체 중단 금지)
- `enabled` 토글, `allow`/`block` 목록, 타임아웃(기본 30초)
- **승인 정책 적용**: `evaluatePermission` 통과 (source: 'mcp')
- 종료 시 자식 프로세스 정리 (`dispose` — `taskkill /T /F` 또는 SIGTERM)
- **환경변수 격리**: stdio MCP 서버 spawn 시 `NVAPI_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `LITELLM_API_KEY` 등 민감 환경변수를 **기본 제외**. `mcpServers.<name>.env`에 명시된 값만 자식 프로세스에 전달. 구현: `spawn` 시 `env: { ...filteredBase, ...serverConfig.env }` — `filteredBase`는 시크릿 패턴(`*API_KEY*`, `*SECRET*`, `*TOKEN*`, `*PASSWORD*`) 포함 변수를 제거한 `process.env` 사본

### 3-B. web_fetch (읽기 전용)

**파일**: `tools/web_fetch.ts` 신규, `config.ts`, `tools/index.ts`

- http/https만 허용
- **SSRF 방지**: 리다이렉트 대상 포함 다음 차단
  - localhost, 127.0.0.0/8, ::1
  - 사설 IP: 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16
  - 링크 로컬: 169.254.0.0/16
- 타임아웃 15초, 다운로드 2MB 제한
- script/style 제거, 텍스트/마크다운 변환
- 출력 16KB 상한
- 승인 정책 + 도메인 allowlist/blocklist (`config.webFetch`)

### 3-C. @image 비전 입력

**파일**: `context.ts`, `provider/anthropic.ts`, `provider/openai-compat.ts`, `types.ts`, `session.ts`

- `@image <path>` 구문 확장 (기존 `@path`와 분리)
- 검증: png/jpg/jpeg/webp/gif 확장자 + 5MB 상한 (`config.maxImageBytes`)
- 어댑터별 변환:
  - Anthropic: `image` 블록 (base64 + mediaType)
  - OpenAI: `image_url` (data URI)
  - NIM: 대부분 미지원 → `supportsVision` false → 경고 후 차단
- `supportsVision` 플래그: 모델명 기반 휴리스틱 (claude-*, gpt-4o, gemini-* 등) + config 오버라이드
- **세션 저장**: base64 원본 대신 `{ type: 'image', filePath, mediaType }` 마커만 저장
- `--resume` 시 파일 경로에서 재로드, 없으면 안내 메시지

**게이트**: `tsc --noEmit` + 단위 테스트 + `config.example.json`/`README.md` 동기화

---

## 단계별 단위 테스트 계획

| 단계 | 테스트 파일 | 검증 항목 |
|------|------------|----------|
| 0 | `test/permissions.test.ts` | catastrophic 최우선 차단(bypass 포함), deny 규칙 차단, plan 모드 쓰기 차단, cwd 외부/위험 git 확인, ask/allow 패턴 매칭, sessionAutoApproved 검증, auto-edit 분기, bypass Shift+Tab 제외, 레거시 safe/all 폴백 |
| 0 | `test/anthropic-stream.test.ts` | content_block 조립 (mock 스트림) |
| 0 | `test/edit-file.test.ts` | CRLF/LF 정규화, 원본 줄바꿈 유지 |
| 0 | `test/mask.test.ts` | nvapi-*/sk-ant-*/sk-* 마스킹 |
| 1 | `test/plan-mode.test.ts` | plan 모드 쓰기/spawn 차단, 읽기만 허용 |
| 1 | `test/custom-commands.test.ts` | $ARGUMENTS 치환, path traversal 차단 |
| 1 | `test/stdin.test.ts` | UTF-8 BOM 제거, 파이프 입력 |
| 2 | `test/compact.test.ts` | tool_call↔tool_result 경계 보존 |
| 2 | `test/rewind.test.ts` | 신규 삭제/수정 복원, 바이너리 제외 |
| 2 | `test/hooks.test.ts` | 타임아웃, plan 스킵, 연속 실패 중단 |
| 2 | `test/prompt-cache.test.ts` | Anthropic 전용 cache_control 격리 |
| 3 | `test/web-fetch.test.ts` | SSRF(사설 IP/localhost/리다이렉트) 차단 |
| 3 | `test/mcp.test.ts` | 네임스페이스 병합, 서버 실패 시 계속 |
| 3 | `test/image.test.ts` | 크기 제한, 미지원 모델 차단, 세션 마커 저장 |

---

## 파일별 변경/신규 목록

### 신규 파일
| 파일 | 단계 | 용도 |
|------|------|------|
| `src/permissions.ts` | 공통 | 권한/승인 정책 계층 |
| `src/mask.ts` | 공통 | API 키 마스킹 |
| `src/mcp.ts` | 3 | MCP 클라이언트 |
| `src/tools/web_fetch.ts` | 3 | 웹 가져오기 도구 |
| `test/permissions.test.ts` | 0 | 권한 정책 테스트 |
| `test/mask.test.ts` | 0 | 마스킹 테스트 |
| `test/anthropic-stream.test.ts` | 0 | Anthropic 스트리밍 테스트 |
| `test/edit-file.test.ts` | 0 | edit_file CRLF 테스트 |
| `test/plan-mode.test.ts` | 1 | plan 모드 테스트 |
| `test/custom-commands.test.ts` | 1 | 커스텀 명령 테스트 |
| `test/stdin.test.ts` | 1 | stdin 파이프 테스트 |
| `test/compact.test.ts` | 2 | compact 테스트 |
| `test/rewind.test.ts` | 2 | rewind 테스트 |
| `test/hooks.test.ts` | 2 | hooks 테스트 |
| `test/prompt-cache.test.ts` | 2 | 캐싱 테스트 |
| `test/web-fetch.test.ts` | 3 | SSRF 테스트 |
| `test/mcp.test.ts` | 3 | MCP 테스트 |
| `test/image.test.ts` | 3 | 이미지 테스트 |

### 수정 파일
| 파일 | 단계 | 변경 내용 |
|------|------|----------|
| `src/types.ts` | 공통 | ContentBlock, ImageBlock, ToolMetadata, RuntimeState, ApprovalMode, HookConfig 재작업 |
| `src/config.ts` | 공통 | approval 4단계('ask'/'auto-edit'/'auto'/'bypass'), permissions(allow/ask/deny), hooks, mcpServers, webFetch, enablePromptCaching, contextWindow + 하위 호환 폴백(safe/all→ask) |
| `src/agent.ts` | 공통 | permissions.ts 사용, RunOptions 확장 |
| `src/tui/app.tsx` | 1 | Shift+Tab/Ctrl+P 4단계 순환, bypass 경고, plan/auto-edit 배지, permissions.ts 위임, 승인 프롬프트 p(영구 저장) |
| `src/commands.ts` | 1,2,3 | /init, /models, /compact, /rewind, 커스텀 명령 로더 |
| `src/undo.ts` | 2 | 턴별 스냅샷 그룹 확장 |
| `src/provider/anthropic.ts` | 2,3 | cache_control, image 블록 |
| `src/provider/openai-compat.ts` | 3 | image_url 변환 |
| `src/tools/index.ts` | 3 | web_fetch, MCP 도구 등록 |
| `src/tools/spawn_agent.ts` | 1 | plan 모드 readOnly:false 차단 |
| `src/index.ts` | 1 | stdin 파이프, --json, --probe, --dangerously-bypass, bin 배선 |
| `src/session.ts` | 3 | 이미지 마커 저장 |
| `package.json` | 1,3 | bin, files, build 스크립트, @modelcontextprotocol/sdk |
| `tsconfig.json` | 1 | outDir, declaration, sourceMap (빌드 설정) |
| `config.example.json` | 전 단계 | 신규 필드 동기화 |
| `README.md` | 전 단계 | 신규 기능 문서화 |

---

## 구현 순서

### 공통 기반 (1~3단계 전체의 토대)
1. `types.ts` 재작업 (ContentBlock, ImageBlock, ToolMetadata, RuntimeState, ApprovalMode 4단계, HookConfig)
2. `config.ts` 확장 (permissions 섹션, approval 4단계, 하위 호환 폴백 safe/all→ask, saveConfig 시크릿 저장 방지)
3. `permissions.ts` 신규 (evaluatePermission: catastrophic→deny→plan→cwd/위험git→ask규칙→sessionAutoApproved→allow규칙→approvalMode 기본) + `mask.ts` 신규
4. `tui/app.tsx` needsApproval을 permissions.ts로 위임 + 승인 프롬프트 p(영구 저장, 시크릿 제외) 옵션 + Shift+Tab 4단계 순환 + bypass 경고
5. 기존 도구들의 `safe?` → `metadata` 마이그레이션
6. `tsc --noEmit` + 기존 테스트 통과 확인

### 1단계 (빠른 UX)
7. plan 모드 + Shift+Tab/Ctrl+P 4단계 순환 + bypass 경고
8. /init
9. --list-models + /models + --probe
10. stdin 파이프 + --json + bin + 빌드 설정 (tsconfig outDir, npm run build)
11. 커스텀 슬래시 명령
12. **게이트**: tsc + 테스트 + config.example.json/README 동기화

### 2단계 (안정성·비용)
13. /compact
14. Anthropic 프롬프트 캐싱
15. 다단계 /rewind
16. post-edit hooks
17. **게이트**: tsc + 테스트 + config.example.json/README 동기화

### 3단계 (범용 확장)
18. MCP 클라이언트 (stdio)
19. web_fetch
20. @image 비전
21. **게이트**: tsc + 테스트 + config.example.json/README 동기화

---

## Verification (전체)

각 단계 완료 시:
1. `npx tsc --noEmit` 통과
2. `npm test` 전체 통과 (기존 + 신규)
3. `config.example.json`에 신규 필드 반영
4. `README.md`에 신규 기능/옵션 문서화
5. CLI 스모크: `npx tsx src/index.ts --help` 정상 출력

최종 통합 검증:
- 클린 디렉토리 `git clone` → `npm install` → `--help` → `--print "hello"` 전체 흐름
- plan 모드에서 write_file 차단 확인
- auto-edit 모드: cwd 내부 write 자동 승인 + 컬러 diff 로그, run_command는 확인
- bypass: `--dangerously-bypass`로 진입, 상태바 빨간 경고, Shift+Tab 순환에서 제외 확인
- 승인 프롬프트 p 옵션: 설정 파일에 allow 규칙 영구 저장 확인
- 규칙 기반 권한: catastrophic 최우선 차단(bypass 포함), deny 규칙 차단, allow/ask 패턴 매칭 확인
- sessionAutoApproved: 'a' 옵션 후 동일 패턴 재호출 시 allow 확인
- saveConfig 시크릿 저장 방지: p 옵션 후 config.json에 API 키 실값 없는지 확인
- MCP 환경변수 격리: spawn 시 NVAPI_KEY 등 미전달, serverConfig.env만 전달 확인
- 레거시 config.json (`"approval": "safe"`) → ask 변환 경고 확인
- 빌드: `npm run build` → `dist/index.js` 생성 + `node dist/index.js --help` 동작 확인
- stdin 파이프: `echo "hello" | nim-coder --json`
- MCP 서버 연결 (로컬 stdio 서버)
- web_fetch SSRF 차단 (localhost 시도 → 차단 확인)