/**
 * Sidebar webview provider for the `ax.panel` view.
 * No-build: loads `media/panel.html` and drives it with postMessage.
 */

import * as vscode from "vscode";
import * as path from "path";
import { ScoreStore, SessionRecord, StoreShape } from "../store/sessionStore";

/** Random nonce per webview load — required by VS Code's enforced CSP intersection. */
function getNonce(): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let n = "";
  for (let i = 0; i < 32; i++) n += chars.charAt(Math.floor(Math.random() * chars.length));
  return n;
}

export interface SidebarDeps {
  store: ScoreStore;
  hasKey: () => boolean;
  showTokens: () => boolean;
  /** Re-evaluate the latest turn of the active session. */
  evaluateNow: () => void;
  installHook: () => void;
  setKey: () => void;
  /** Diagnostic log sink (the extension's output channel). */
  onLog?: (msg: string) => void;
}

/** Shape posted to the webview (and the webview's initial "ready" reply). */
export interface SidebarState {
  sessionList: Array<{ agent: string; sessionId: string; startedAt: string; lastAt: string; turns: number; project?: string }>;
  session: SessionRecord | undefined;
  error?: string;
  hasKey: boolean;
  showTokens: boolean;
}

export class SidebarProvider implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | null = null;
  private viewResolved = false;
  private activeIndex: number | null = null; // sessionList index, or null = most recent

  constructor(private readonly ctx: vscode.ExtensionContext, private readonly deps: SidebarDeps) {
    ctx.subscriptions.push(
      vscode.window.registerWebviewViewProvider("ax.panel", this)
    );
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    this.viewResolved = true;
    view.webview.options = { enableScripts: true };
    try {
      view.webview.html = this.html(view.webview);
    } catch (e) {
      this.deps.onLog?.("sidebar: failed to load panel.html: " + String(e));
      return;
    }
    view.webview.onDidReceiveMessage((m) => {
      this.deps.onLog?.(`sidebar: ← webview message ${JSON.stringify(m).slice(0, 120)}`);
      this.onMsg(m);
    });
    this.deps.onLog?.("sidebar: webview resolved — waiting for state message");
    this.push();
  }

  /** Push current store state to the webview. Call after every store change. */
  push(sessionError?: string): void {
    if (!this.view) {
      // Log only until the first resolve — after that, a closed panel is normal.
      if (!this.viewResolved) this.deps.onLog?.("sidebar: push skipped — panel not opened yet");
      return;
    }
    const list = this.deps.store.listSessions();
    const idx = this.activeIndex != null && this.activeIndex < list.length ? this.activeIndex : 0;
    const session = idx === 0 ? list[0] : list[idx];
    const state: SidebarState = {
      sessionList: list.map((s) => ({
        agent: s.agent,
        sessionId: s.sessionId,
        startedAt: s.startedAt,
        lastAt: s.lastAt,
        turns: s.turns.length,
        project: s.project,
      })),
      session: session ?? undefined,
      error: sessionError,
      hasKey: this.deps.hasKey(),
      showTokens: this.deps.showTokens(),
    };
    this.deps.onLog?.(
      `sidebar: → state message posted (${state.sessionList.length} session(s))`
    );
    this.view.webview.postMessage({ type: "state", ...state });
  }

  private onMsg(m: { type: string; index?: number }): void {
    switch (m.type) {
      case "ready":
        this.push();
        break;
      case "session":
        this.activeIndex = m.index ?? 0;
        this.push();
        break;
      case "evaluateNow":
        this.deps.evaluateNow();
        break;
      case "setKey":
        this.deps.setKey();
        break;
      case "installHook":
        this.deps.installHook();
        break;
    }
  }

  private html(webview: vscode.Webview): string {
    const file = path.join(this.ctx.extensionPath, "src", "ui", "media", "panel.html");
    const fs = require("fs") as typeof import("fs");
    let raw = fs.readFileSync(file, "utf8");
    // VS Code enforces its own CSP on webviews and INTERSECTS it with this
    // meta tag — a bare 'unsafe-inline' does not reliably survive that,
    // which is why the panel sat on "Loading…" (static HTML rendered, but
    // the inline script never executed). Use the official sample pattern:
    // a fresh nonce per load, plus cspSource so VS Code's own injected
    // scripts (acquireVsCodeApi) stay allowed.
    const nonce = getNonce();
    raw = raw.replace(
      "<head>",
      `<head>\n<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'nonce-${nonce}' ${webview.cspSource};">`
    );
    raw = raw.replace("<script>", `<script nonce="${nonce}">`);
    return raw;
  }
}

export type { SessionRecord, StoreShape };
