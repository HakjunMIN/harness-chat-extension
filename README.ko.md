# Harness Extension (한국어)

VS Code 채팅 패널에서 로컬 Codex app-server와 WebSocket JSON-RPC로 연결되는 채팅 참여자 확장입니다. `@Harness`로 AI 코딩 도우미와 대화할 수 있습니다.

## 주요 기능

- `@Harness` 채팅 참여자 — `@Harness <메시지>`로 대화
- 인라인 승인 버튼 — 명령 실행/파일 변경 승인 또는 취소
- 세션 관리 — 스레드 유지 및 리셋 지원
- 플랜 모드 — `/plan`으로 구조화된 플래닝 모드 전환
- 에이전트 모드 — `/agent`로 완전 자율 모드 전환(승인 생략)

## 요구 사항

- VS Code 1.90+
- 실행 중인 Codex app-server (기본값: `ws://127.0.0.1:8765`)
- GitHub Copilot 확장 설치 및 로그인

## 시작하기

1. 로컬에서 Codex app-server를 실행합니다.
2. VS Code에서 Chat 패널을 엽니다(`Ctrl+Alt+I` / `Cmd+Alt+I`).
3. `@Harness hello`로 대화를 시작합니다.

## 빌드

1. 의존성 설치: `npm install`
2. 컴파일: `npm run compile` (또는 `npm run watch`)
3. VSIX 패키징(선택): `npx @vscode/vsce package`

## 설치

패키징된 VSIX를 다음 중 한 가지로 설치합니다.

- CLI: `code --install-extension harness-extension-0.0.1.vsix`
- VS Code UI: 확장 탭 → `...` → VSIX에서 설치...

## 명령어

| 명령어 | 설명 |
|---|---|
| `/plan` | 플랜 모드 토글 |
| `/agent` | 에이전트 모드 토글(모든 승인 자동 처리) |
| `/reset` | 세션 리셋(새 스레드 시작) |
| `/status` | 연결 상태, 모델, 스레드 정보 표시 |

## 설정

VS Code 설정에서 `harness.*`로 구성합니다.

| 설정 | 기본값 | 설명 |
|---|---|---|
| `harness.appServerUrl` | `ws://127.0.0.1:8765` | Codex app-server WebSocket URL |
| `harness.model` | `""` | 모델 오버라이드(예: `o4-mini`) |
| `harness.developerInstructions` | `""` | 각 턴에 추가되는 개발자 지시문 |
| `harness.planMode` | `false` | 기본 플랜 모드 활성화 |
| `harness.agentMode` | `false` | 명령 실행 자동 승인(approvalPolicy = never) |

## 승인 흐름

에이전트가 쉘 명령 실행 또는 파일 변경을 요청하면 다음 중 하나를 선택합니다.

- 승인 — 1회 허용
- 세션 동안 승인 — 현재 세션 동안 허용
- 취소 — 거부

에이전트 모드에서는 모든 작업이 자동 승인됩니다.

## 문제 해결

- `ws` 패키지가 번들에 포함되지 않아 런타임 실패가 발생할 수 있습니다. 이 경우 `--no-dependencies` 없이 다시 패키징하세요.

## 라이선스

MIT
