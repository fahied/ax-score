import * as vscode from "vscode";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { StatusBar } from "./ui/statusBar";
import { SidebarProvider } from "./ui/sidebar";
import { InboxWatcher } from "./adapters/inbox";
import { INBOX_ROOT, installClaudeCodeHook } from "./adapters/installHook";
import { claudeConfigDir, hasClaudeCredential, readClaudeAuth } from "./adapters/claudeSettings";
import { parseLastTurnFromFile } from "./adapters/claudeCode";
import { TurnEvent, Turn } from "./adapters/types";
import { readSettings, API_KEY_SECRET, parseManualBaseline, resolveEvaluatorAuth, workspaceDirs } from "./config";
import { computeFlags, resolveBaseline, DIMS, Scores, CLEAN_BASELINE } from "./evaluator/flags";
import { evaluateTurn } from "./evaluator/client";
import { RUBRIC_VERSION, RUBRIC_SYSTEM_PROMPT } from "./evaluator/rubric";
import { ScoreStore } from "./store/sessionStore";
import { FileStore } from "./store/fileStore";

// --- module-level state ------------------------------------------------
let secrets: vscode.SecretStorage;
let output: vscode.OutputChannel;
let statusBar: StatusBar;
let sidebar: SidebarProvider;
let store: ScoreStore;

/** Serial queue: one in-flight evaluation at a time (keeps the rubric cache hot). */
let queue: Promise<unknown> = Promise.resolve();

/** The last transcript per session, kept in memory so "re-evaluate" works. */
const lastTranscript = new Map<string, { turn: Turn; baseline: Scores; scoredAt: number }>();
let keyCache = false;

/** Refresh the cached "does a key exist?" check (cheap, avoids a secret read per UI push). */
function refreshKeyCache(): void {
  const claude = readClaudeAuth({ homeDir: os.homedir(), workspaceDirs: workspaceDirs() });
  if (hasClaudeCredential(claude)) {
    keyCache = true;
    return;
  }
  Promise.resolve(secrets.get(API_KEY_SECRET))
    .then((k) => (keyCache = !!k))
    .catch(() => (keyCache = false));
}

const say = (msg: string) =>
  output?.appendLine(`[${new Date().toISOString()}] ${msg}`);

export function activate(context: vscode.ExtensionContext): void {
  secrets = context.secrets;
  output = vscode.window.createOutputChannel("AX Score");
  context.subscriptions.push(output);

  statusBar = new StatusBar(context);
  statusBar.showBoot();

  // --- score store (persisted to globalStorage) ---
  const fileStore = new FileStore(context.globalStorageUri.fsPath);
  context.subscriptions.push({ dispose: () => fileStore.dispose() });
  store = new ScoreStore(fileStore, () => pushSidebar());

  // --- sidebar webview ---
  sidebar = new SidebarProvider(context, {
    store,
    hasKey: () => keyCache, // refreshed after set; see refreshKeyCache()
    showTokens: () => readSettings().showTokenCost,
    evaluateNow: () => {
      const rec = store.listSessions()[0];
      if (!rec) {
        vscode.window.showInformationMessage("AX Score: no session to re-evaluate yet.");
        return;
      }
      void reevaluateLatest(rec.sessionId);
    },
    installHook: () => runInstallHook(context),
    setKey: () => runSetKey(),
    onLog: say,
  });

  // --- Claude Code adapter: inbox watcher ---
  const watcher = new InboxWatcher({ inboxRoot: INBOX_ROOT, onEvent: handleTurnEvent, onLog: say });
  watcher.start();
  context.subscriptions.push({ dispose: () => watcher.stop() });

  // --- commands ---
  context.subscriptions.push(
    vscode.commands.registerCommand("ax.openPanel", () => {
      pushSidebar();
      output.show();
    }),
    vscode.commands.registerCommand("ax.evaluateNow", () => {
      const rec = store.listSessions()[0];
      if (!rec) {
        vscode.window.showInformationMessage("AX Score: no session to re-evaluate yet.");
        return;
      }
      void reevaluateLatest(rec.sessionId);
    }),
    vscode.commands.registerCommand("ax.setApiKey", () => runSetKey()),
    vscode.commands.registerCommand("ax.setAnthropicBaseUrl", () => runSetAnthropicBaseUrl()),
    vscode.commands.registerCommand("ax.installClaudeCodeHook", () => runInstallHook(context)),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("ax")) {
        refreshStatusFromStore();
        pushSidebar();
      }
    })
  );

  snapshotRubric(context);
  watchClaudeSettings(context);
  refreshKeyCache();

  say("extension activated (phases 1–4: status bar + inbox + evaluator + sidebar)");
  void logCredentialSource();
  const loaded = store.listSessions();
  say(
    `store: ${loaded.length} session(s) loaded — ` +
      loaded.map((s) => `${s.agent} ${s.sessionId.slice(0, 8)} (${s.turns.length} turns)`).join(", ")
  );
  refreshStatusFromStore();
  // Prime the sidebar; if the panel isn't open yet this logs a single
  // "push skipped" line so the log shows the webview's lifecycle state.
  pushSidebar();
}

// --- pipeline ----------------------------------------------------------

function handleTurnEvent(e: TurnEvent): void {
  const s = readSettings();
  if (!s.enabled) {
    say(`turn ${e.sessionId} ignored — ax.enabled is off`);
    return;
  }
  if (e.agent === "claude-code" && !s.claudeCodeEnabled) {
    say(`turn ${e.sessionId} ignored — ax.claudeCode.enabled is off`);
    return;
  }
  say(`turn completed — session ${e.sessionId}`);
  const turn = parseLastTurnFromFile(e.transcriptPath, e.sessionId);
  if (!turn) {
    say("  parser: no completed turn found in transcript");
    return;
  }
  const toolUses = turn.messages.reduce((n, m) => n + (m.toolUses?.length ?? 0), 0);
  const tokens = (turn.totalUsage?.inputTokens ?? 0) + (turn.totalUsage?.outputTokens ?? 0);
  say(
    `  turn ${turn.promptIndex} captured: ${turn.messages.length} msgs, ` +
      `${toolUses} tool uses, ${tokens} tokens`
  );

  // Serialize evaluations; the baseline is resolved at ENQUEUE time so the
  // "first-turn" baseline is pinned to the first evaluation of the session.
  const session = store.getSession(turn.sessionId);
  const baseline = resolveBaseline(
    s.baselineMode,
    session?.firstTurnScores,
    parseManualBaseline(s.manualBaselineStr)
  );
  lastTranscript.set(turn.sessionId, { turn, baseline, scoredAt: Date.now() });

  // The hook reports the cwd of the run — record it as the project so the
  // UI can group sessions by workspace.
  const project = e.cwd;
  queue = queue.then(() => processTurn(turn, s, baseline, project));
}

async function processTurn(
  turn: Turn,
  s: ReturnType<typeof readSettings>,
  baseline: Scores,
  project?: string
): Promise<void> {
  statusBar.showScoring();
  const auth = await resolveEvaluatorAuth(secrets, s);
  const result = await evaluateTurn(turn, {
    apiKey: auth.apiKey,
    authToken: auth.authToken,
    model: s.evaluatorModel,
    contextTurns: s.contextTurns,
    baseUrl: auth.baseUrl,
  });
  if (!result.ok) {
    say(`  evaluator error: ${result.message}`);
    refreshStatusFromStore();
    pushSidebar(result.message);
    return;
  }
  const ev = result.evaluation;
  const flags = computeFlags(ev.scores, baseline);
  const tokens =
    turn.totalUsage &&
    ({
      input: turn.totalUsage.inputTokens,
      output: turn.totalUsage.outputTokens,
    } as { input: number; output: number });
  store.recordTurn(turn.sessionId, turn.agent, turn.promptIndex, turn.prompt, ev, baseline, flags, tokens, project);
  say(
    `  scored turn ${turn.promptIndex}: ` +
      DIMS.map((d) => ev.scores[d]).join("·") +
      (flags.any ? " ⚠" : "") +
      (project ? ` · ${project}` : "")
  );
  refreshStatusFromStore();
}

/** "Re-evaluate": re-score the session's newest turn from the kept transcript. */
async function reevaluateLatest(sessionId: string): Promise<void> {
  const kept = lastTranscript.get(sessionId);
  const s = readSettings();
  if (!kept) {
    // Transcript wasn't captured in this activation (reloaded). Fall back to
    // re-reading the last stored turn's evaluation: re-flag against the
    // current baseline mode instead of re-calling the API.
    const rec = store.getSession(sessionId);
    const last = rec?.turns[rec!.turns.length - 1];
    if (!last) {
      vscode.window.showInformationMessage("AX Score: no transcript captured this session to re-evaluate.");
      return;
    }
    const baseline = resolveBaseline(
      s.baselineMode,
      rec!.firstTurnScores,
      parseManualBaseline(s.manualBaselineStr)
    );
    const flags = computeFlags(last.evaluation.scores, baseline);
    store.recordTurn(sessionId, last.agent, last.promptIndex, last.prompt, last.evaluation, baseline, flags, last.tokens);
    say(`re-flagged turn ${last.promptIndex} against current baseline mode`);
    return;
  }
  const auth = await resolveEvaluatorAuth(secrets, s);
  const result = await evaluateTurn(kept.turn, {
    apiKey: auth.apiKey,
    authToken: auth.authToken,
    model: s.evaluatorModel,
    contextTurns: s.contextTurns,
    baseUrl: auth.baseUrl,
  });
  if (!result.ok) {
    vscode.window.showErrorMessage("AX Score: " + result.message);
    return;
  }
  const ev = result.evaluation;
  const flags = computeFlags(ev.scores, kept.baseline);
  const tokens =
    kept.turn.totalUsage &&
    ({
      input: kept.turn.totalUsage.inputTokens,
      output: kept.turn.totalUsage.outputTokens,
    } as { input: number; output: number });
  store.recordTurn(kept.turn.sessionId, kept.turn.agent, kept.turn.promptIndex, kept.turn.prompt, ev, kept.baseline, flags, tokens);
  say(`re-evaluated turn ${kept.turn.promptIndex}: ` + DIMS.map((d) => ev.scores[d]).join("·"));
}

function refreshStatusFromStore(): void {
  const s = readSettings();
  const rec = store.listSessions()[0];
  if (!s.enabled || !rec || rec.turns.length === 0) {
    statusBar.showBoot();
    return;
  }
  const last = rec.turns[rec.turns.length - 1];
  const flaggedDims = DIMS.filter((d) => last.flags.per[d]?.flag);
  statusBar.show(
    last.evaluation.scores,
    last.flags.any,
    `AX Score — ${rec.agent} session ${rec.sessionId.slice(0, 8)}\n` +
      `model ${last.evaluation.model} · rubric ${last.evaluation.rubricVersion}\n` +
      (flaggedDims.length ? `flagged: ${flaggedDims.join(", ")}\n` : "") +
      "click for details"
  );
}

function runSetKey(): void {
  vscode.window
    .showInputBox({
      title: "Anthropic API key",
      password: true,
      placeHolder: "sk-ant-…",
      prompt: "Fallback only. AX Score prefers ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN in ~/.claude/settings.json.",
    })
    .then(async (v) => {
      if (!v) return;
      await secrets.store(API_KEY_SECRET, v.trim());
      keyCache = true;
      refreshKeyCache();
      say("API key saved.");
      pushSidebar();
      vscode.window.showInformationMessage("AX Score: API key saved.");
    });
}

function runSetAnthropicBaseUrl(): void {
  const config = vscode.workspace.getConfiguration("ax");
  const current = config.get<string>("anthropicBaseUrl", "https://api.anthropic.com");
  void vscode.window
    .showInputBox({
      title: "Anthropic-compatible API base URL",
      value: current,
      placeHolder: "https://api.anthropic.com",
      prompt: "Fallback only. AX Score prefers ANTHROPIC_BASE_URL in ~/.claude/settings.json. AX Score appends /v1/messages.",
      validateInput: (value) => {
        try {
          const url = new URL(value.trim());
          if (url.protocol !== "http:" && url.protocol !== "https:") {
            return "Enter a URL starting with http:// or https://.";
          }
          if (url.pathname.replace(/\/+$/, "").endsWith("/v1/messages")) {
            return "Enter the base URL, not the full /v1/messages endpoint.";
          }
          return undefined;
        } catch {
          return "Enter a valid URL.";
        }
      },
    })
    .then(async (value) => {
      if (value === undefined) return;
      const baseUrl = value.trim().replace(/\/+$/, "");
      try {
        await config.update("anthropicBaseUrl", baseUrl, vscode.ConfigurationTarget.Global);
        say(`Anthropic base URL set to ${baseUrl}`);
        vscode.window.showInformationMessage("AX Score: Anthropic base URL saved.");
      } catch (error) {
        const message = `Could not save Anthropic base URL: ${String(error)}`;
        say(message);
        vscode.window.showErrorMessage(`AX Score: ${message}`);
      }
    });
}

async function logCredentialSource(): Promise<void> {
  const auth = await resolveEvaluatorAuth(secrets, readSettings());
  if (auth.source === "none") {
    say("credentials: none — add env.ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN to ~/.claude/settings.json");
    return;
  }
  say(`credentials: ${auth.source}` + (auth.baseUrl ? ` · base ${auth.baseUrl}` : ""));
}

function watchClaudeSettings(context: vscode.ExtensionContext): void {
  const dirs = new Set<string>([claudeConfigDir(os.homedir())]);
  for (const ws of workspaceDirs()) dirs.add(path.join(ws, ".claude"));
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    try {
      const watcher = fs.watch(dir, { persistent: false }, (_event, filename) => {
        const name = filename?.toString() ?? "";
        if (name !== "settings.json" && name !== "settings.local.json") return;
        refreshKeyCache();
        pushSidebar();
        void logCredentialSource();
      });
      context.subscriptions.push({
        dispose: () => {
          try {
            watcher.close();
          } catch {
            /* already closed */
          }
        },
      });
    } catch {
      /* directory may disappear; next activate re-attaches */
    }
  }
}

function runInstallHook(context: vscode.ExtensionContext): void {
  const res = installClaudeCodeHook(context.extensionUri.fsPath, say);
  output.show();
  vscode.window.showInformationMessage(res.message);
}

function snapshotRubric(context: vscode.ExtensionContext): void {
  try {
    const dir = path.join(context.globalStorageUri.fsPath, "rubric-snapshots");
    fs.mkdirSync(dir, { recursive: true });
    const p = path.join(dir, RUBRIC_VERSION + ".txt");
    if (!fs.existsSync(p)) fs.writeFileSync(p, RUBRIC_SYSTEM_PROMPT + "\n");
  } catch (e) {
    say("rubric snapshot failed: " + String(e));
  }
}

function pushSidebar(error?: string): void {
  sidebar.push(error);
}

export function deactivate(): void {}
