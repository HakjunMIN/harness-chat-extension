# Codex App Server VSCode Chat extension (chat participant)

A VS Code chat participant that connects to a local [Codex app-server](https://developers.openai.com/codex/app-server) via WebSocket JSON-RPC, enabling AI-powered coding assistance directly in the VS Code Chat panel.

## Features

- **`@Harness` chat participant** — chat with the Codex agent using `@Harness <message>`
- **Inline approval buttons** — approve or cancel command executions and file changes directly in the chat response
- **Session management** — persistent threads across turns with reset support
- **Plan mode** — use `/plan` to toggle structured planning mode
- **Agent mode** — use `/agent` to toggle fully autonomous mode (no approval prompts)

## Requirements

- VS Code 1.90+
- A running [Codex app-server](https://developers.openai.com/codex/app-server) (default: `ws://127.0.0.1:60000`)
- GitHub Copilot extension installed and signed in

## Getting Started

1. Start the Codex app-server locally
2. Open VS Code and open the Chat panel (`Ctrl+Alt+I` / `Cmd+Alt+I`)
3. Type `@Harness hello` to start a conversation
@
## Build

1. Install dependencies: `npm install`
2. Compile: `npm run compile` (or `npm run watch`)
3. Package a VSIX (optional): `npx @vscode/vsce package`

## Install

Install the packaged VSIX in one of these ways:

- CLI: `code --install-extension harness-extension-0.0.1.vsix`
- VS Code UI: Extensions view → `...` → Install from VSIX...

## Commands

| Command | Description |
|---|---|
| `/plan` | Toggle plan mode on/off |
| `/agent` | Toggle agent mode on/off (auto-approves all actions) |
| `/reset` | Reset the session and start a new thread |
| `/status` | Show connection status, model, and thread info |

## Settings

Configure in VS Code settings (`harness.*`):

| Setting | Default | Description |
|---|---|---|
| `harness.appServerUrl` | `ws://127.0.0.1:60000` | WebSocket URL of the Codex app-server |
| `harness.model` | `""` | Override the model (e.g. `o4-mini`) |
| `harness.developerInstructions` | `""` | Custom system prompt / developer instructions |
| `harness.planMode` | `false` | Enable plan mode by default |
| `harness.agentMode` | `false` | Enable agent mode by default (skips approval prompts) |

## Approval Flow

When the agent wants to run a shell command or modify a file, it asks for approval:

- **✅ Approve** — allow once
- **✅ Approve for Session** — allow for the rest of the session
- **❌ Cancel** — reject the action

In **agent mode**, all actions are automatically approved.

## Troubleshooting

- Runtime failures can occur if the `ws` package is excluded from the bundle. Repackage without `--no-dependencies`.

## License

MIT
