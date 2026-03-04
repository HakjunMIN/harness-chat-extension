import * as vscode from "vscode";
import type { InitializeParams } from "../protocol/InitializeParams";
import type { ThreadStartParams } from "../protocol/v2/ThreadStartParams";
import type { ThreadStartResponse } from "../protocol/v2/ThreadStartResponse";
import type { TurnStartParams } from "../protocol/v2/TurnStartParams";
import type { TurnStartResponse } from "../protocol/v2/TurnStartResponse";
import type { SandboxPolicy } from "../protocol/v2/SandboxPolicy";
import type { TurnInterruptParams } from "../protocol/v2/TurnInterruptParams";
import type { UserInput } from "../protocol/v2/UserInput";
import type { CommandExecutionRequestApprovalParams } from "../protocol/v2/CommandExecutionRequestApprovalParams";
import type { CommandExecutionRequestApprovalResponse } from "../protocol/v2/CommandExecutionRequestApprovalResponse";
import type { CommandExecutionApprovalDecision } from "../protocol/v2/CommandExecutionApprovalDecision";
import type { FileChangeRequestApprovalParams } from "../protocol/v2/FileChangeRequestApprovalParams";
import type { FileChangeRequestApprovalResponse } from "../protocol/v2/FileChangeRequestApprovalResponse";
import type { FileChangeApprovalDecision } from "../protocol/v2/FileChangeApprovalDecision";
import type { ToolRequestUserInputParams } from "../protocol/v2/ToolRequestUserInputParams";
import type { ToolRequestUserInputResponse } from "../protocol/v2/ToolRequestUserInputResponse";
import type { DynamicToolCallParams } from "../protocol/v2/DynamicToolCallParams";
import type { DynamicToolCallResponse } from "../protocol/v2/DynamicToolCallResponse";
import type { ApplyPatchApprovalParams } from "../protocol/ApplyPatchApprovalParams";
import type { ApplyPatchApprovalResponse } from "../protocol/ApplyPatchApprovalResponse";
import type { ExecCommandApprovalParams } from "../protocol/ExecCommandApprovalParams";
import type { ExecCommandApprovalResponse } from "../protocol/ExecCommandApprovalResponse";
import type { ReviewDecision } from "../protocol/ReviewDecision";
import type { ServerNotification } from "../protocol/ServerNotification";
import type { ServerRequest } from "../protocol/ServerRequest";
import type { RequestId } from "../protocol/RequestId";
import type { ThreadItem } from "../protocol/v2/ThreadItem";
import type { TurnPlanStep } from "../protocol/v2/TurnPlanStep";
import { CodexClient } from "./codexClient";

// ===========================================================================
// Constants
// ===========================================================================
const EXTENSION_ID = "local.harness";
const CLIENT_NAME = "harness_vscode";
const CLIENT_TITLE = "Harness VS Code Extension";
const CLIENT_VERSION = "0.0.1";
const DEFAULT_WS_URL = "ws://127.0.0.1:8765";

// ===========================================================================
// Output channel (for diagnostics)
// ===========================================================================
const output = vscode.window.createOutputChannel("Harness");

function log(msg: string) {
  const ts = new Date().toISOString();
  output.appendLine(`[${ts}] ${msg}`);
}

// ===========================================================================
// Session state
// ===========================================================================
interface SessionState {
  threadId: string | null;
  model: string | null;
  modelProvider: string | null;
  cwd: string | null;
}

const session: SessionState = {
  threadId: null,
  model: null,
  modelProvider: null,
  cwd: null,
};

// ===========================================================================
// Per-turn state – tracks the active response stream so notification handlers
// that fire outside the main request handler can still write to the chat.
// ===========================================================================
interface ActiveTurn {
  turnId: string;
  threadId: string;
  response: vscode.ChatResponseStream;
  /** Used to render command execution output inline with context. */
  activeItems: Map<string, ThreadItem>;
}
let activeTurn: ActiveTurn | null = null;

// ===========================================================================
// Pending approval resolvers – keyed by unique approval key.
// When the user clicks an inline chat button, the corresponding resolver is
// invoked with the decision string, fulfilling the Promise that the request
// handler is awaiting.
// ===========================================================================
const pendingApprovalResolvers = new Map<string, (decision: string) => void>();
let approvalCounter = 0;

function nextApprovalKey(prefix: string): string {
  return `${prefix}-${++approvalCounter}`;
}

/** Cancel all pending approvals (e.g. when a turn ends). */
function clearPendingApprovals() {
  for (const [, resolver] of pendingApprovalResolvers) {
    resolver("cancel");
  }
  pendingApprovalResolvers.clear();
}

// ===========================================================================
// Configuration
// ===========================================================================
function getConfig() {
  const cfg = vscode.workspace.getConfiguration("harness");
  return {
    appServerUrl: cfg.get<string>("appServerUrl", DEFAULT_WS_URL),
    model: cfg.get<string>("model", ""),
    developerInstructions: cfg.get<string>("developerInstructions", ""),
    planMode: cfg.get<boolean>("planMode", false),
    agentMode: cfg.get<boolean>("agentMode", false),
  };
}

function getCwd(): string | null {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? null;
}

// ===========================================================================
// Client lifecycle
// ===========================================================================
async function ensureInitialized(client: CodexClient) {
  const cfg = getConfig();
  client.setUrl(cfg.appServerUrl);

  const params: InitializeParams = {
    clientInfo: {
      name: CLIENT_NAME,
      title: CLIENT_TITLE,
      version: CLIENT_VERSION,
    },
    capabilities: {
      experimentalApi: true,
    },
  };

  await client.ensureInitialized(params);
}

async function ensureThread(client: CodexClient): Promise<{ threadId: string; model: string | null }> {
  if (session.threadId) {
    return { threadId: session.threadId, model: session.model };
  }

  const cfg = getConfig();
  const cwd = getCwd();
  session.cwd = cwd;

  const params: ThreadStartParams = {
    model: cfg.model || undefined,
    modelProvider: undefined,
    cwd: cwd ?? undefined,
    approvalPolicy: undefined,
    sandbox: "workspace-write",
    config: undefined,
    serviceName: "vscode",
    baseInstructions: undefined,
    developerInstructions: cfg.developerInstructions || undefined,
    personality: undefined,
    ephemeral: undefined,
    experimentalRawEvents: false,
    persistExtendedHistory: true,
  };

  const resp = (await client.sendRequest("thread/start", params)) as ThreadStartResponse;
  session.threadId = resp.thread.id;
  session.model = resp.model ?? null;
  session.modelProvider = resp.modelProvider ?? null;
  log(`Thread started: ${resp.thread.id} (model=${resp.model})`);
  return { threadId: resp.thread.id, model: resp.model ?? null };
}

// ===========================================================================
// UserInput helpers
// ===========================================================================
function toUserInput(text: string): UserInput[] {
  return [{ type: "text", text, text_elements: [] }];
}

// ===========================================================================
// Approval decision label helpers
// ===========================================================================
function formatDecisionLabel(decision: CommandExecutionApprovalDecision): string {
  if (decision === "accept") return "$(check) Accept";
  if (decision === "acceptForSession") return "$(check-all) Accept for Session";
  if (decision === "decline") return "$(x) Decline";
  if (decision === "cancel") return "$(close) Cancel";
  if (typeof decision === "object" && decision !== null) {
    if ("acceptWithExecpolicyAmendment" in decision) {
      return "$(check) Accept with Policy Amendment";
    }
    if ("applyNetworkPolicyAmendment" in decision) {
      return "$(globe) Apply Network Policy";
    }
  }
  return "Select";
}

// ===========================================================================
// Server Request handlers (approvals, tool calls, auth refresh)
// ===========================================================================
async function handleServerRequest(client: CodexClient, req: ServerRequest) {
  switch (req.method) {
    // -- v2 command execution approval --
    case "item/commandExecution/requestApproval": {
      const params = req.params;
      const decision = await promptCommandApproval(params);
      const response: CommandExecutionRequestApprovalResponse = { decision };
      client.sendResponse(req.id, response);
      return;
    }

    // -- v2 file change approval --
    case "item/fileChange/requestApproval": {
      const params = req.params;
      const decision = await promptFileChangeApproval(params);
      const response: FileChangeRequestApprovalResponse = { decision };
      client.sendResponse(req.id, response);
      return;
    }

    // -- v2 tool user input --
    case "item/tool/requestUserInput": {
      const params = req.params;
      const response = await promptToolUserInput(params);
      client.sendResponse(req.id, response);
      return;
    }

    // -- v2 dynamic tool call --
    case "item/tool/call": {
      const params = req.params;
      const result = await handleDynamicToolCall(params);
      client.sendResponse(req.id, result);
      return;
    }

    // -- ChatGPT external token refresh --
    case "account/chatgptAuthTokens/refresh": {
      // We don't own external tokens – respond empty to acknowledge.
      client.sendResponse(req.id, {});
      return;
    }

    // -- Legacy patch approval --
    case "applyPatchApproval": {
      const decision = await promptLegacyPatchApproval(req.params);
      const response: ApplyPatchApprovalResponse = { decision };
      client.sendResponse(req.id, response);
      return;
    }

    // -- Legacy exec approval --
    case "execCommandApproval": {
      const decision = await promptLegacyExecApproval(req.params);
      const response: ExecCommandApprovalResponse = { decision };
      client.sendResponse(req.id, response);
      return;
    }

    default: {
      const unhandled = req as unknown as { method?: string; id?: RequestId };
      log(`Unhandled server request: ${unhandled.method ?? "unknown"}`);
      if (unhandled.id !== undefined) {
        client.sendError(unhandled.id, { code: -32601, message: "Method not found" });
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Prompt: command execution approval
// ---------------------------------------------------------------------------
async function promptCommandApproval(params: CommandExecutionRequestApprovalParams): Promise<CommandExecutionApprovalDecision> {
  const cfg = getConfig();

  // In agent mode, auto-approve.
  if (cfg.agentMode) {
    return "accept";
  }

  // ── Inline chat buttons (preferred UX) ──
  if (activeTurn) {
    const stream = activeTurn.response;
    const approvalKey = nextApprovalKey("exec");

    const cmd = params.command ?? "unknown command";
    const cwd = params.cwd ?? "";

    stream.markdown(`\n\n---\n⚠️ **Command approval required**\n\n`);
    if (params.reason) {
      stream.markdown(`**Reason:** ${params.reason}\n\n`);
    }
    stream.markdown(`\`\`\`shell\n${cmd}\n\`\`\`\n\n`);
    if (cwd) {
      stream.markdown(`📂 *cwd:* \`${cwd}\`\n\n`);
    }

    stream.button({
      command: "harness.approveExec",
      arguments: [approvalKey],
      title: "✅ Approve",
    });
    stream.button({
      command: "harness.approveExecForSession",
      arguments: [approvalKey],
      title: "✅ Approve for Session",
    });
    stream.button({
      command: "harness.declineExec",
      arguments: [approvalKey],
      title: "❌ Cancel",
    });

    return new Promise<CommandExecutionApprovalDecision>((resolve) => {
      pendingApprovalResolvers.set(approvalKey, (d) => {
        pendingApprovalResolvers.delete(approvalKey);
        resolve(d as CommandExecutionApprovalDecision);
      });
    });
  }

  // ── Fallback: QuickPick modal ──
  const decisions = params.availableDecisions ?? (["accept", "decline", "cancel"] as CommandExecutionApprovalDecision[]);
  const items = decisions.map((d) => ({
    label: formatDecisionLabel(d),
    description: typeof d === "string" ? d : JSON.stringify(d),
    decision: d,
  }));

  const cmdPreview = params.command ? `Command: ${params.command}` : undefined;
  const cwdInfo = params.cwd ? ` (cwd: ${params.cwd})` : "";
  const selected = await vscode.window.showQuickPick(items, {
    title: params.reason ?? "Command approval required",
    placeHolder: cmdPreview ? `${cmdPreview}${cwdInfo}` : undefined,
    ignoreFocusOut: true,
  });

  return selected?.decision ?? "cancel";
}

// ---------------------------------------------------------------------------
// Prompt: file change approval
// ---------------------------------------------------------------------------
async function promptFileChangeApproval(_params: FileChangeRequestApprovalParams): Promise<FileChangeApprovalDecision> {
  const cfg = getConfig();

  if (cfg.agentMode) {
    return "accept";
  }

  // ── Inline chat buttons (preferred UX) ──
  if (activeTurn) {
    const stream = activeTurn.response;
    const approvalKey = nextApprovalKey("file");

    stream.markdown(`\n\n---\n⚠️ **File change approval required**\n\n`);
    if (_params.reason) {
      stream.markdown(`**Reason:** ${_params.reason}\n\n`);
    }
    if (_params.grantRoot) {
      stream.markdown(`📂 *Grant write access:* \`${_params.grantRoot}\`\n\n`);
    }

    stream.button({
      command: "harness.approveFileChange",
      arguments: [approvalKey],
      title: "✅ Approve",
    });
    stream.button({
      command: "harness.approveFileChangeForSession",
      arguments: [approvalKey],
      title: "✅ Approve for Session",
    });
    stream.button({
      command: "harness.declineFileChange",
      arguments: [approvalKey],
      title: "❌ Cancel",
    });

    return new Promise<FileChangeApprovalDecision>((resolve) => {
      pendingApprovalResolvers.set(approvalKey, (d) => {
        pendingApprovalResolvers.delete(approvalKey);
        resolve(d as FileChangeApprovalDecision);
      });
    });
  }

  // ── Fallback: QuickPick modal ──
  const items: { label: string; decision: FileChangeApprovalDecision }[] = [
    { label: "$(check) Accept", decision: "accept" },
    { label: "$(check-all) Accept for Session", decision: "acceptForSession" },
    { label: "$(x) Decline", decision: "decline" },
    { label: "$(close) Cancel", decision: "cancel" },
  ];

  const selected = await vscode.window.showQuickPick(items, {
    title: _params.reason ?? "File change approval required",
    placeHolder: _params.grantRoot ? `Grant write access: ${_params.grantRoot}` : undefined,
    ignoreFocusOut: true,
  });

  return selected?.decision ?? "cancel";
}

// ---------------------------------------------------------------------------
// Prompt: tool user input (questions with options / free text)
// ---------------------------------------------------------------------------
async function promptToolUserInput(params: ToolRequestUserInputParams): Promise<ToolRequestUserInputResponse> {
  const answers: ToolRequestUserInputResponse["answers"] = {};

  for (const question of params.questions) {
    if (question.options && question.options.length > 0) {
      const items = question.options.map((opt) => ({
        label: opt.label,
        description: opt.description,
      }));
      if (question.isOther) {
        items.push({ label: "Other…", description: "Enter a custom response" });
      }

      const selected = await vscode.window.showQuickPick(items, {
        title: question.header,
        placeHolder: question.question,
        ignoreFocusOut: true,
      });

      if (!selected) continue;

      if (selected.label === "Other…") {
        const text = await vscode.window.showInputBox({
          prompt: question.question,
          password: question.isSecret,
          ignoreFocusOut: true,
        });
        if (text !== undefined) {
          answers[question.id] = { answers: [text] };
        }
      } else {
        answers[question.id] = { answers: [selected.label] };
      }
    } else {
      const text = await vscode.window.showInputBox({
        prompt: question.question,
        password: question.isSecret,
        ignoreFocusOut: true,
      });
      if (text !== undefined) {
        answers[question.id] = { answers: [text] };
      }
    }
  }

  return { answers };
}

// ---------------------------------------------------------------------------
// Dynamic tool calls (client-side tools)
// ---------------------------------------------------------------------------
async function handleDynamicToolCall(params: DynamicToolCallParams): Promise<DynamicToolCallResponse> {
  try {
    const args = params.arguments as Record<string, unknown> | null;
    switch (params.tool) {
      case "vscode.openFile": {
        const path = args?.path as string | undefined;
        if (!path) throw new Error("Missing path argument.");
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(path));
        await vscode.window.showTextDocument(doc, { preview: true });
        return {
          contentItems: [{ type: "inputText", text: `Opened ${path}` }],
          success: true,
        };
      }

      case "vscode.readFile": {
        const path = args?.path as string | undefined;
        if (!path) throw new Error("Missing path argument.");
        const data = await vscode.workspace.fs.readFile(vscode.Uri.file(path));
        const text = Buffer.from(data).toString("utf8");
        return {
          contentItems: [{ type: "inputText", text }],
          success: true,
        };
      }

      case "vscode.showInformationMessage": {
        const message = args?.message as string | undefined;
        if (!message) throw new Error("Missing message argument.");
        void vscode.window.showInformationMessage(message);
        return {
          contentItems: [{ type: "inputText", text: "Displayed message" }],
          success: true,
        };
      }

      default:
        return {
          contentItems: [{ type: "inputText", text: `Tool not implemented: ${params.tool}` }],
          success: false,
        };
    }
  } catch (err) {
    return {
      contentItems: [{ type: "inputText", text: (err as Error).message }],
      success: false,
    };
  }
}

// ---------------------------------------------------------------------------
// Legacy approval prompts
// ---------------------------------------------------------------------------
async function promptLegacyPatchApproval(_params: ApplyPatchApprovalParams): Promise<ReviewDecision> {
  const items = [
    { label: "$(check) Approve", decision: "approved" },
    { label: "$(check-all) Approve for Session", decision: "approved_for_session" },
    { label: "$(x) Deny", decision: "denied" },
    { label: "$(close) Abort", decision: "abort" },
  ];
  const selected = await vscode.window.showQuickPick(items, {
    title: "Patch approval required",
    ignoreFocusOut: true,
  });
  return (selected?.decision ?? "abort") as ReviewDecision;
}

async function promptLegacyExecApproval(_params: ExecCommandApprovalParams): Promise<ReviewDecision> {
  const items = [
    { label: "$(check) Approve", decision: "approved" },
    { label: "$(check-all) Approve for Session", decision: "approved_for_session" },
    { label: "$(x) Deny", decision: "denied" },
    { label: "$(close) Abort", decision: "abort" },
  ];
  const selected = await vscode.window.showQuickPick(items, {
    title: "Command approval required",
    ignoreFocusOut: true,
  });
  return (selected?.decision ?? "abort") as ReviewDecision;
}

// ===========================================================================
// HTML-to-Markdown conversion
// ===========================================================================

/**
 * Convert HTML-like tags commonly found in server output to Markdown equivalents.
 * VS Code's chat view does not render raw HTML, so tags like <details>, <summary>,
 * <b>, <pre>, etc. would appear as literal text. This function converts them into
 * their Markdown counterparts.
 */
function htmlToMarkdown(text: string): string {
  let result = text;

  // <details><summary>Title</summary>Content</details>
  // → bold title header + content block
  result = result.replace(
    /<details>\s*<summary>(.*?)<\/summary>([\s\S]*?)<\/details>/gi,
    (_match, summary, content) => {
      const trimmedContent = (content as string).trim();
      return `\n**${(summary as string).trim()}**\n${trimmedContent}\n`;
    },
  );

  // Standalone <summary>...</summary> (not inside <details>)
  result = result.replace(/<summary>(.*?)<\/summary>/gi, '**$1**');

  // Unmatched <details> / </details>
  result = result.replace(/<\/?details>/gi, '');

  // <b> / <strong>
  result = result.replace(/<(?:b|strong)>(.*?)<\/(?:b|strong)>/gi, '**$1**');

  // <i> / <em>
  result = result.replace(/<(?:i|em)>(.*?)<\/(?:i|em)>/gi, '*$1*');

  // <code>
  result = result.replace(/<code>(.*?)<\/code>/gi, '`$1`');

  // <pre>..content..</pre>
  result = result.replace(/<pre>([\s\S]*?)<\/pre>/gi, '\n```\n$1\n```\n');

  // <br> / <br/>
  result = result.replace(/<br\s*\/?>/gi, '\n');

  // <p>..content..</p>
  result = result.replace(/<p>([\s\S]*?)<\/p>/gi, '\n$1\n');

  // <a href="url">text</a>
  result = result.replace(/<a\s+href="([^"]*)"[^>]*>(.*?)<\/a>/gi, '[$2]($1)');

  // <ul>/<ol> wrappers
  result = result.replace(/<\/?[ou]l>/gi, '');

  // <li>
  result = result.replace(/<li>(.*?)<\/li>/gi, '- $1');

  // <h1>–<h6>
  result = result.replace(/<h1>(.*?)<\/h1>/gi, '# $1');
  result = result.replace(/<h2>(.*?)<\/h2>/gi, '## $1');
  result = result.replace(/<h3>(.*?)<\/h3>/gi, '### $1');
  result = result.replace(/<h4>(.*?)<\/h4>/gi, '#### $1');
  result = result.replace(/<h5>(.*?)<\/h5>/gi, '##### $1');
  result = result.replace(/<h6>(.*?)<\/h6>/gi, '###### $1');

  // <hr> / <hr/>
  result = result.replace(/<hr\s*\/?>/gi, '\n---\n');

  // <blockquote>
  result = result.replace(/<blockquote>([\s\S]*?)<\/blockquote>/gi, (_m, c) => {
    return (c as string)
      .trim()
      .split('\n')
      .map((line: string) => `> ${line}`)
      .join('\n');
  });

  return result;
}

// ===========================================================================
// Notification rendering
// ===========================================================================
function renderPlanSteps(steps: TurnPlanStep[], explanation: string | null): string {
  const lines: string[] = [];
  if (explanation) {
    lines.push(`**Plan:** ${explanation}\n`);
  }
  for (const step of steps) {
    const icon =
      step.status === "completed" ? "✅" : step.status === "inProgress" ? "🔄" : "⬜";
    lines.push(`${icon} ${step.step}`);
  }
  return lines.join("\n");
}

function renderThreadItem(item: ThreadItem, stream: vscode.ChatResponseStream) {
  switch (item.type) {
    case "commandExecution": {
      const status = item.status === "completed" ? "✅" : item.status === "failed" ? "❌" : "⏳";
      stream.markdown(`\n\n---\n**${status} Command:**\n\`\`\`shell\n${item.command}\n\`\`\`\n`);
      if (item.aggregatedOutput) {
        stream.markdown(`\n**Output**\n\`\`\`\n${item.aggregatedOutput}\n\`\`\`\n`);
      }
      if (item.exitCode !== null && item.exitCode !== undefined) {
        stream.markdown(`\nExit code: \`${item.exitCode}\``);
      }
      if (item.durationMs !== null && item.durationMs !== undefined) {
        stream.markdown(` (${(item.durationMs / 1000).toFixed(1)}s)`);
      }
      stream.markdown("\n\n");
      break;
    }

    case "fileChange": {
      const status = item.status === "completed" ? "✅" : item.status === "failed" ? "❌" : "⏳";
      for (const change of item.changes) {
        const kind = change.kind;
        const kindLabel = kind.type === "add" ? "created" : kind.type === "delete" ? "deleted" : "modified";
        stream.markdown(`\n\n---\n**${status} File ${kindLabel}:** \`${change.path}\`\n`);
        if (change.diff) {
          stream.markdown(`\n\`\`\`diff\n${change.diff}\n\`\`\`\n`);
        }
      }
      break;
    }

    case "mcpToolCall": {
      const status = item.status === "completed" ? "✅" : item.status === "failed" ? "❌" : "⏳";
      stream.markdown(
        `\n\n---\n**${status} MCP Tool:** \`${item.server}/${item.tool}\`\n`,
      );
      if (item.error) {
        stream.markdown(`\nError: ${item.error.message ?? JSON.stringify(item.error)}\n`);
      }
      break;
    }

    case "webSearch": {
      stream.markdown(`\n\n---\n🔍 **Web search:** ${item.query}\n`);
      break;
    }

    case "imageView": {
      stream.markdown(`\n\n---\n🖼️ **Image:** \`${item.path}\`\n`);
      break;
    }

    case "enteredReviewMode": {
      stream.markdown(`\n\n---\n📝 **Entered review mode:** ${item.review}\n`);
      break;
    }

    case "exitedReviewMode": {
      stream.markdown(`\n\n---\n📝 **Review complete:**\n${item.review}\n`);
      break;
    }

    case "contextCompaction": {
      stream.markdown(`\n\n---\n🗜️ *Context compacted*\n`);
      break;
    }

    default:
      // agentMessage, plan, reasoning, userMessage, dynamicToolCall, collabAgentToolCall
      // handled via delta streams or not rendered inline.
      break;
  }
}

/**
 * Main notification dispatcher – called for every ServerNotification while a
 * turn is active.
 */
function handleNotification(
  note: ServerNotification,
  response: vscode.ChatResponseStream,
  turnId: string,
  statusBar: vscode.StatusBarItem,
) {
  const method = note.method;
  const params = note.params as Record<string, unknown>;

  switch (method) {
    // -- Agent message text streaming --
    case "item/agentMessage/delta": {
      if (params.turnId === turnId) {
        const raw = (params.delta as string) ?? "";
        response.markdown(htmlToMarkdown(raw));
      }
      return;
    }

    // -- Plan delta streaming --
    case "item/plan/delta": {
      if (params.turnId === turnId) {
        const raw = (params.delta as string) ?? "";
        response.markdown(htmlToMarkdown(raw));
      }
      return;
    }

    // -- Plan structure update --
    case "turn/plan/updated": {
      if (params.turnId === turnId) {
        const plan = renderPlanSteps(
          (params.plan as TurnPlanStep[]) ?? [],
          (params.explanation as string | null) ?? null,
        );
        response.markdown(`\n\n${plan}\n\n`);
      }
      return;
    }

    // -- Item lifecycle: started --
    case "item/started": {
      if (params.turnId === turnId) {
        const item = params.item as ThreadItem;
        activeTurn?.activeItems.set(item.id ?? "", item);
        // Render structured items immediately (commands, file changes …).
        renderThreadItem(item, response);
      }
      return;
    }

    // -- Item lifecycle: completed --
    case "item/completed": {
      if (params.turnId === turnId) {
        const item = params.item as ThreadItem;
        activeTurn?.activeItems.delete(item.id ?? "");
        // Render the final state for non-streaming items.
        renderThreadItem(item, response);
      }
      return;
    }

    // -- Command execution stdout/stderr delta --
    case "item/commandExecution/outputDelta": {
      if (params.turnId === turnId) {
        // Stream output inline – keep it compact.
        const delta = (params.delta as string) ?? "";
        if (delta) {
          response.markdown(htmlToMarkdown(delta));
        }
      }
      return;
    }

    // -- File change output delta --
    case "item/fileChange/outputDelta": {
      if (params.turnId === turnId) {
        const delta = (params.delta as string) ?? "";
        if (delta) {
          response.markdown(htmlToMarkdown(delta));
        }
      }
      return;
    }

    // -- Reasoning summary streaming --
    case "item/reasoning/summaryTextDelta": {
      if (params.turnId === turnId) {
        const delta = (params.delta as string) ?? "";
        if (delta) {
          response.markdown(htmlToMarkdown(delta));
        }
      }
      return;
    }

    // -- Turn diff updated (aggregate diff across all file changes) --
    case "turn/diff/updated": {
      // Optionally we could render the aggregated diff; not all UIs do.
      return;
    }

    // -- Error notification --
    case "error": {
      const err = params.error as { message?: string } | undefined;
      const willRetry = params.willRetry as boolean | undefined;
      const msg = err?.message ?? "Unknown error";
      response.markdown(`\n\n⚠️ **Error:** ${htmlToMarkdown(msg)}${willRetry ? " *(retrying…)*" : ""}\n`);
      return;
    }

    // -- Turn started --
    case "turn/started": {
      statusBar.text = "$(sync~spin) Harness: working…";
      statusBar.show();
      return;
    }

    // -- Thread name updated --
    case "thread/name/updated": {
      const name = (params as { name?: string }).name;
      if (name) {
        log(`Thread name: ${name}`);
      }
      return;
    }

    // -- Token usage --
    case "thread/tokenUsage/updated": {
      // Could render in status bar if desired.
      return;
    }

    // -- Config warning --
    case "configWarning": {
      log(`Config warning: ${JSON.stringify(params)}`);
      return;
    }

    // -- Deprecation notice --
    case "deprecationNotice": {
      const msg = (params as { message?: string }).message ?? "Deprecation notice";
      void vscode.window.showWarningMessage(`Harness: ${msg}`);
      return;
    }

    // -- Model rerouted --
    case "model/rerouted": {
      log(`Model rerouted: ${JSON.stringify(params)}`);
      return;
    }

    default:
      // Not all notifications need rendering; silently ignore unknown ones.
      return;
  }
}

// ===========================================================================
// Status bar
// ===========================================================================
function createStatusBar(): vscode.StatusBarItem {
  const bar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  bar.text = "$(robot) Harness";
  bar.tooltip = "Harness app-server extension";
  bar.command = "harness.showMenu";
  bar.show();
  return bar;
}

// ===========================================================================
// Activation
// ===========================================================================
export function activate(context: vscode.ExtensionContext) {
  const client = new CodexClient(getConfig().appServerUrl);
  const statusBar = createStatusBar();

  // -----------------------------------------------------------------------
  // Global request handler
  // -----------------------------------------------------------------------
  client.on("request", async (req: ServerRequest) => {
    try {
      await handleServerRequest(client, req);
    } catch (err) {
      log(`Request handler error: ${(err as Error).message}`);
      try {
        client.sendError(req.id, { code: -32603, message: (err as Error).message });
      } catch {
        // ignore
      }
    }
  });

  // -----------------------------------------------------------------------
  // Global notification handler (for non-turn events)
  // -----------------------------------------------------------------------
  client.on("notification", (note: ServerNotification) => {
    if (note.method === "configWarning") {
      log(`Config warning: ${JSON.stringify(note.params)}`);
    } else if (note.method === "account/updated") {
      log(`Account updated: ${JSON.stringify(note.params)}`);
    }
  });

  client.on("error", (err: Error) => {
    log(`Client error: ${err.message}`);
  });

  client.on("close", () => {
    log("WebSocket closed");
      statusBar.text = "$(robot) Harness (disconnected)";
  });

  client.on("connected", () => {
    log("WebSocket connected");
    statusBar.text = "$(robot) Harness";
  });

  // -----------------------------------------------------------------------
  // Chat participant
  // -----------------------------------------------------------------------
  const participant = vscode.chat.createChatParticipant(EXTENSION_ID, async (request, _context, response, token) => {
    const cfg = getConfig();

    // === Slash commands ===
    if (request.command === "plan") {
      const newValue = !cfg.planMode;
      await vscode.workspace.getConfiguration("harness").update("planMode", newValue, vscode.ConfigurationTarget.Global);
      response.markdown(`Plan mode is now **${newValue ? "enabled" : "disabled"}**.`);
      return;
    }

    if (request.command === "agent") {
      const newValue = !cfg.agentMode;
      await vscode.workspace.getConfiguration("harness").update("agentMode", newValue, vscode.ConfigurationTarget.Global);
      response.markdown(`Agent mode is now **${newValue ? "enabled" : "disabled"}**. ${newValue ? "Commands and file changes will be auto-approved." : "Approvals will be requested."}`);
      return;
    }

    if (request.command === "reset") {
      session.threadId = null;
      session.model = null;
      session.modelProvider = null;
      response.markdown("Session reset. A new thread will be created on the next message.");
      return;
    }

    if (request.command === "status") {
      const connected = client.isConnected ? "connected" : "disconnected";
      const thread = session.threadId ?? "none";
      const model = session.model ?? "default";
      response.markdown(
        `**Status**\n- Server: \`${cfg.appServerUrl}\` (${connected})\n- Thread: \`${thread}\`\n- Model: \`${model}\`\n- Plan mode: ${cfg.planMode ? "on" : "off"}\n- Agent mode: ${cfg.agentMode ? "on" : "off"}`,
      );
      return;
    }

    // === Normal prompt ===
    if (!request.prompt) {
      response.markdown(`Enter a prompt to send to Harness.`);
      return;
    }

    // Connect & initialize
    try {
      statusBar.text = "$(sync~spin) Harness: connecting…";
      await ensureInitialized(client);
    } catch (err) {
      statusBar.text = "$(error) Harness (error)";
      response.markdown(`❌ **Connection error:** ${(err as Error).message}\n\nMake sure the Harness app-server is running at \`${cfg.appServerUrl}\`.`);
      return;
    }

    // Ensure thread
    let thread: { threadId: string; model: string | null };
    try {
      thread = await ensureThread(client);
    } catch (err) {
      response.markdown(`❌ **Thread error:** ${(err as Error).message}`);
      return;
    }

    // Build turn params
    const sandboxPolicy: SandboxPolicy = cfg.agentMode
      ? { type: "dangerFullAccess" }
      : {
          type: "workspaceWrite",
          writableRoots: session.cwd ? [session.cwd] : [],
          readOnlyAccess: { type: "fullAccess" },
          networkAccess: true,
          excludeTmpdirEnvVar: false,
          excludeSlashTmp: false,
        };

    const turnParams: TurnStartParams = {
      threadId: thread.threadId,
      input: toUserInput(request.prompt),
      approvalPolicy: cfg.agentMode ? "never" : undefined,
      sandboxPolicy,
      model: cfg.model || undefined,
      collaborationMode: cfg.planMode && session.model
        ? {
            mode: "plan",
            settings: {
              model: session.model,
              reasoning_effort: null,
              developer_instructions: cfg.developerInstructions || null,
            },
          }
        : undefined,
    };

    // Start the turn
    let turnResponse: TurnStartResponse;
    try {
      statusBar.text = "$(sync~spin) Harness: starting turn…";
      turnResponse = (await client.sendRequest("turn/start", turnParams)) as TurnStartResponse;
    } catch (err) {
      statusBar.text = "$(robot) Harness";
      response.markdown(`❌ **Turn start error:** ${(err as Error).message}`);
      return;
    }

    const turnId = turnResponse.turn.id;
    statusBar.text = "$(sync~spin) Harness: working…";

    // Set up active turn context.
    activeTurn = {
      turnId,
      threadId: thread.threadId,
      response,
      activeItems: new Map(),
    };

    // Subscribe to notifications for this turn.
    const noteHandler = (note: ServerNotification) =>
      handleNotification(note, response, turnId, statusBar);
    client.on("notification", noteHandler);

    // Wait for turn/completed.
    const completion = new Promise<void>((resolve) => {
      const onComplete = (note: ServerNotification) => {
        if (
          note.method === "turn/completed" &&
          (note.params as { turn?: { id?: string } }).turn?.id === turnId
        ) {
          client.off("notification", onComplete);
          resolve();
        }
      };
      client.on("notification", onComplete);
    });

    // Handle cancellation.
    const onCancel = token.onCancellationRequested(() => {
      const interruptParams: TurnInterruptParams = { threadId: thread.threadId, turnId };
      void client.sendRequest("turn/interrupt", interruptParams).catch(() => {
        // Ignore – the turn may already be done.
      });
    });

    try {
      await completion;
    } finally {
      client.off("notification", noteHandler);
      onCancel.dispose();
      activeTurn = null;
      // Cancel any pending approval requests from this turn.
      clearPendingApprovals();
      statusBar.text = "$(robot) Harness";
    }
  });

  // Set participant metadata.
  participant.iconPath = new vscode.ThemeIcon("robot");

  // -----------------------------------------------------------------------
  // Approval button commands
  // -----------------------------------------------------------------------
  const approveExecCmd = vscode.commands.registerCommand(
    "harness.approveExec",
    (approvalKey: string) => {
      const resolver = pendingApprovalResolvers.get(approvalKey);
      if (resolver) resolver("accept");
    },
  );

  const approveExecForSessionCmd = vscode.commands.registerCommand(
    "harness.approveExecForSession",
    (approvalKey: string) => {
      const resolver = pendingApprovalResolvers.get(approvalKey);
      if (resolver) resolver("acceptForSession");
    },
  );

  const declineExecCmd = vscode.commands.registerCommand(
    "harness.declineExec",
    (approvalKey: string) => {
      const resolver = pendingApprovalResolvers.get(approvalKey);
      if (resolver) resolver("cancel");
    },
  );

  const approveFileChangeCmd = vscode.commands.registerCommand(
    "harness.approveFileChange",
    (approvalKey: string) => {
      const resolver = pendingApprovalResolvers.get(approvalKey);
      if (resolver) resolver("accept");
    },
  );

  const approveFileChangeForSessionCmd = vscode.commands.registerCommand(
    "harness.approveFileChangeForSession",
    (approvalKey: string) => {
      const resolver = pendingApprovalResolvers.get(approvalKey);
      if (resolver) resolver("acceptForSession");
    },
  );

  const declineFileChangeCmd = vscode.commands.registerCommand(
    "harness.declineFileChange",
    (approvalKey: string) => {
      const resolver = pendingApprovalResolvers.get(approvalKey);
      if (resolver) resolver("cancel");
    },
  );

  // -----------------------------------------------------------------------
  // Commands
  // -----------------------------------------------------------------------
  const showMenuCmd = vscode.commands.registerCommand("harness.showMenu", async () => {
    const items: vscode.QuickPickItem[] = [
      { label: "$(refresh) Reset Session", description: "Start a new thread" },
      { label: "$(info) Show Status", description: "Display connection & session info" },
      { label: "$(output) Show Output", description: "Open the Harness output channel" },
      { label: "$(plug) Reconnect", description: "Reconnect to the app-server" },
    ];
    const selected = await vscode.window.showQuickPick(items, { title: "Harness" });
    if (!selected) return;
    switch (selected.label) {
      case "$(refresh) Reset Session":
        session.threadId = null;
        session.model = null;
        session.modelProvider = null;
        void vscode.window.showInformationMessage("Harness session reset.");
        break;
      case "$(info) Show Status": {
        const connected = client.isConnected ? "connected" : "disconnected";
        void vscode.window.showInformationMessage(
          `Harness: ${connected} | Thread: ${session.threadId ?? "none"} | Model: ${session.model ?? "default"}`,
        );
        break;
      }
      case "$(output) Show Output":
        output.show();
        break;
      case "$(plug) Reconnect":
        client.disconnect();
        try {
          await ensureInitialized(client);
          void vscode.window.showInformationMessage("Harness: reconnected to app-server.");
        } catch (err) {
          void vscode.window.showErrorMessage(`Harness: reconnect failed – ${(err as Error).message}`);
        }
        break;
    }
  });

  // -----------------------------------------------------------------------
  // React to configuration changes
  // -----------------------------------------------------------------------
  const configWatcher = vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration("harness.appServerUrl")) {
      const newUrl = vscode.workspace.getConfiguration("harness").get<string>("appServerUrl", DEFAULT_WS_URL);
      client.setUrl(newUrl); // closes old socket immediately
      // Also reset the thread so the next message starts fresh.
      session.threadId = null;
      session.model = null;
      session.modelProvider = null;
      statusBar.text = "$(robot) Harness";
      log(`appServerUrl changed to ${newUrl} – session reset`);
      void vscode.window.showInformationMessage(`Harness: app-server URL updated to ${newUrl}. Session reset.`);
    }
  });

  // -----------------------------------------------------------------------
  // Disposables
  // -----------------------------------------------------------------------
  context.subscriptions.push(
    participant,
    statusBar,
    output,
    showMenuCmd,
    approveExecCmd,
    approveExecForSessionCmd,
    declineExecCmd,
    approveFileChangeCmd,
    approveFileChangeForSessionCmd,
    declineFileChangeCmd,
    configWatcher,
    new vscode.Disposable(() => client.disconnect()),
  );
}

export function deactivate() {
  // Cleanup handled by disposables.
}
