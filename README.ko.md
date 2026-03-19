# VS Code Chat용 Harness Extension

Harness Extension은 VS Code Chat 패널을 로컬 [Codex app-server](https://developers.openai.com/codex/app-server)에 WebSocket JSON-RPC로 연결하는 채팅 참여자 확장입니다. `@Harness`로 에이전트와 대화하고, 명령 실행과 파일 변경 요청을 채팅 안에서 승인하며, 여러 턴에 걸쳐 같은 Codex 스레드를 이어서 사용할 수 있습니다.

## 제공 기능

- VS Code 채팅 참여자 `@Harness` 제공
- 기본값 `ws://127.0.0.1:8765`의 로컬 app-server 연결
- 에이전트 응답, 플랜 업데이트, 명령 출력, 파일 diff를 채팅에 스트리밍
- 명령 실행과 파일 변경에 대한 인라인 승인 버튼 제공
- 세션 상태를 유지해 `/reset` 전까지 같은 스레드를 이어서 사용
- 상태바 항목을 통해 세션 리셋, 상태 확인, 출력 채널 열기, 재연결 지원

## 요구 사항

- VS Code `1.90+`
- WebSocket으로 접근 가능한 Codex app-server
- 채팅 참여자 사용이 가능한 GitHub Copilot Chat 환경

## 빠른 시작

1. 의존성을 설치하고 확장을 빌드합니다.

```bash
npm install
npm run compile
```

2. VSIX를 패키징합니다.

```bash
npx @vscode/vsce package
```

3. 생성된 VSIX를 설치합니다.

```bash
code --install-extension harness-extension-0.0.1.vsix
```

4. app-server 주소가 기본값이 아니라면 VS Code 설정에서 `harness.appServerUrl`을 수정합니다.
5. Codex app-server를 실행합니다.
6. Chat 패널에서 `@Harness hello`를 보냅니다.

## 일상적인 사용 흐름

- `@Harness <메시지>`로 대화를 시작합니다.
- `/status`로 현재 서버, 스레드, 모델, 모드 상태를 확인합니다.
- `/reset`으로 현재 스레드를 버리고 다음 메시지부터 새 스레드를 시작합니다.
- 상태바의 `Harness` 항목을 클릭하면 다음 빠른 작업을 사용할 수 있습니다.
  - Reset Session
  - Show Status
  - Show Output
  - Reconnect

## 설정

다음 설정은 `harness.*` 아래에서 구성합니다.

| 설정 | 기본값 | 설명 |
|---|---|---|
| `harness.appServerUrl` | `ws://127.0.0.1:8765` | Codex app-server의 WebSocket URL |
| `harness.model` | `""` | thread start와 turn start에 적용할 선택적 모델 오버라이드 |
| `harness.developerInstructions` | `""` | 스레드 시작 또는 재개 시 추가로 붙는 개발자 지시문 |
| `harness.planMode` | `false` | 현재 모델/세션이 지원하면 플랜 협업 모드로 턴 시작 |
| `harness.agentMode` | `false` | 작업을 자동 승인하고 전체 권한 샌드박스로 턴 시작 |

권장 최소 설정 예시:

```json
{
  "harness.appServerUrl": "ws://127.0.0.1:8765",
  "harness.model": "o4-mini",
  "harness.developerInstructions": "Follow the repository conventions."
}
```

참고:

- `harness.appServerUrl`을 바꾸면 기존 소켓을 닫고 현재 세션을 즉시 리셋합니다.
- `harness.developerInstructions`는 한 번의 프롬프트에만 붙는 값이 아니라, 스레드 시작과 재개 시점에 적용됩니다.

## 슬래시 명령어

| 명령어 | 설명 |
|---|---|
| `/plan` | 플랜 모드 토글 |
| `/agent` | 에이전트 모드 토글 |
| `/reset` | 현재 스레드를 지우고 다음 메시지에서 새 스레드 생성 |
| `/status` | 서버 URL, 연결 상태, 스레드 id, 모델, 현재 모드 표시 |

## 승인과 샌드박스 동작

기본 모드에서는 `workspace-write` 샌드박스로 턴을 시작하고, 명령 실행 또는 파일 변경 전에 승인 요청을 표시합니다. 가능하면 채팅 안에 인라인 버튼으로 표시하고, 해당 UI를 쓸 수 없으면 Quick Pick으로 대체합니다.

승인 선택지는 다음과 같습니다.

- `Approve`
- `Approve for Session`
- `Decline`

`agent mode`를 켜면 다음이 함께 바뀝니다.

- approval policy가 `never`로 설정됨
- 명령 실행과 파일 변경 요청이 자동 승인됨
- 턴 샌드박스가 `dangerFullAccess`로 전환됨

즉, 이 모드는 단순히 승인 팝업만 생략하는 것이 아니라 전체 권한으로 실행하는 신뢰된 에이전트 모드입니다.

## 연결과 세션 동작

- 실제 연결 초기화는 프롬프트를 보낼 때 수행됩니다.
- WebSocket이 끊기면 backoff를 두고 자동 재연결을 시도합니다.
- 턴 도중 연결이 끊기면 다음 메시지에서 기존 스레드 재개를 시도합니다.
- 세션 상태에는 현재 스레드 id, 모델, 모델 제공자, 작업 디렉터리가 유지됩니다.

## 출력과 진단

진단 로그는 `Harness` 출력 채널에 기록됩니다. 다음 위치에서 열 수 있습니다.

- 상태바 메뉴
- `View -> Output`에서 `Harness` 선택

재연결 루프, 초기화 실패, 처리되지 않은 서버 요청, 설정 경고를 볼 때 가장 먼저 확인할 위치입니다.

## 개발 워크플로

1. [`src/`](/Users/andy/works/ai/codex-custom-extension/src)에서 코드를 수정합니다.
2. `npm run compile`로 컴파일합니다.
3. `npm test`로 테스트를 실행합니다.
4. `npx @vscode/vsce package`로 VSIX를 패키징합니다.
5. VS Code에 VSIX를 다시 설치하고 채팅 흐름을 수동 검증합니다.

## 문제 해결

- 채팅에서 `@Harness`가 보이지 않으면 GitHub Copilot Chat 사용 가능 여부와 VS Code 버전을 먼저 확인합니다.
- 연결 실패가 나면 app-server가 실제로 `harness.appServerUrl`과 동일한 주소에서 실행 중인지 확인합니다.
- 서버 주소를 바꾼 뒤 세션이 초기화되는 것은 정상 동작입니다. URL 변경 시 스레드를 리셋하도록 구현되어 있습니다.
- 패키징 후 런타임에서 WebSocket 관련 오류가 나면 `ws` 의존성이 번들에서 빠지지 않도록 패키징 옵션을 확인합니다.

## 테스트

현재 검증 명령:

```bash
npm run compile
npm test
```

현재 테스트는 WebSocket JSON-RPC 클라이언트와 Markdown 렌더링 유틸리티를 다룹니다.

## 라이선스

MIT
