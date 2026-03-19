# Harness Extension for VS Code Chat

Harness Extension is a VS Code chat participant that connects the Chat panel to a local [Codex app-server](https://developers.openai.com/codex/app-server) over WebSocket JSON-RPC. It lets you talk to the agent with `@Harness`, review command and file-change requests inline, and keep a persistent Codex thread across turns.

## What It Does

- Exposes `@Harness` as a VS Code chat participant
- Connects to a local app-server at `ws://127.0.0.1:8765` by default
- Streams agent replies, plan updates, command output, and file diffs into the chat response
- Supports inline approval buttons for command execution and file changes
- Keeps session state so the next prompt resumes the same thread unless you reset it
- Adds a status bar entry with quick actions for reset, status, output, and reconnect

## Requirements

- VS Code `1.90+`
- A running Codex app-server reachable over WebSocket
- GitHub Copilot Chat available in VS Code so chat participants can be used

## Quick Start

1. Install dependencies and build the extension:

```bash
npm install
npm run compile
```

2. Package a VSIX:

```bash
npx @vscode/vsce package
```

3. Install the generated VSIX:

```bash
code --install-extension harness-extension-0.0.1.vsix
```

4. In VS Code settings, configure `harness.appServerUrl` if your app-server is not using the default address.
5. Start the Codex app-server.
6. Open the Chat panel and send `@Harness hello`.

## Everyday Usage

- Start a chat with `@Harness <message>`
- Use `/status` to confirm the active server, thread, model, and mode flags
- Use `/reset` to discard the current thread and start a new one on the next prompt
- Click the `Harness` status bar item for quick actions:
  - Reset Session
  - Show Status
  - Show Output
  - Reconnect

## Settings

Configure these settings under `harness.*`:

| Setting | Default | Description |
|---|---|---|
| `harness.appServerUrl` | `ws://127.0.0.1:8765` | WebSocket URL of the Codex app-server |
| `harness.model` | `""` | Optional model override for thread start and turn start |
| `harness.developerInstructions` | `""` | Additional developer instructions appended when a thread starts or resumes |
| `harness.planMode` | `false` | Starts turns in plan collaboration mode when supported by the current model/session |
| `harness.agentMode` | `false` | Auto-approves actions and starts turns with full-access sandboxing |

Recommended minimum configuration:

```json
{
  "harness.appServerUrl": "ws://127.0.0.1:8765",
  "harness.model": "o4-mini",
  "harness.developerInstructions": "Follow the repository conventions."
}
```

Notes:

- Changing `harness.appServerUrl` immediately resets the current session and closes the old socket.
- `harness.developerInstructions` is applied on thread start and thread resume, not only to a single prompt.

## Slash Commands

| Command | Description |
|---|---|
| `/plan` | Toggle plan mode on or off |
| `/agent` | Toggle agent mode on or off |
| `/reset` | Clear the current thread and create a new one on the next message |
| `/status` | Show server URL, connection state, thread id, model, and current mode flags |

## Approval and Sandbox Model

By default, the extension starts turns with a workspace-write sandbox and asks before command execution or file changes. Approval requests appear inline in the chat response, with a Quick Pick fallback if no active turn UI is available.

Available approval actions:

- `Approve`
- `Approve for Session`
- `Decline`

When `agent mode` is enabled:

- approval policy becomes `never`
- command and file-change prompts are auto-accepted
- the turn sandbox switches to `dangerFullAccess`

That mode is intentionally powerful and should be treated as trusted-agent execution.

## Connection and Session Behavior

- The extension initializes the app-server connection on demand when you send a prompt
- If the WebSocket drops, it automatically retries with backoff
- If a disconnect happens mid-turn, the next message attempts to resume the existing thread
- Session state tracks the current thread id, model, model provider, and workspace cwd

## Output and Diagnostics

The extension writes diagnostic messages to the `Harness` output channel. Open it from:

- the status bar menu
- `View -> Output`, then select `Harness`

This is the first place to check for reconnect loops, initialization failures, unhandled server requests, or config warnings.

## Development Workflow

1. Edit files in [`src/`](/Users/andy/works/ai/codex-custom-extension/src).
2. Compile with `npm run compile`.
3. Run tests with `npm test`.
4. Package with `npx @vscode/vsce package`.
5. Reinstall the VSIX in VS Code and validate the chat flow manually.

## Troubleshooting

- If `@Harness` does not appear in chat, confirm GitHub Copilot Chat is available and that VS Code is new enough to support chat participants.
- If the extension cannot connect, verify the app-server is running at the exact `harness.appServerUrl` value.
- If the session seems stale after changing server endpoints, that is expected: the extension resets the thread when `harness.appServerUrl` changes.
- If packaging succeeds but runtime fails with missing WebSocket support, package without excluding dependencies so `ws` is bundled.

## Testing

Current verification commands:

```bash
npm run compile
npm test
```

The test suite currently covers the WebSocket JSON-RPC client and markdown rendering helpers.

## License

MIT
