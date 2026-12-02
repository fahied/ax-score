/**
 * Sidebar webview provider for the `ax.panel` view.
 * No-build: loads `media/panel.html` and drives it with postMessage.
 */

import * as vscode from "vscode";
import * as path from "path";
import { ScoreStore, SessionRecord, StoreShape } from "../store/sessionStore";

export interface SidebarDeps {
  store: ScoreStore;
  hasKey: () => boolean;
  showTokens: () => boolean;
  /** Re-evaluate the latest turn of the active session. */
  evaluateNow: () => void;
  installHook: () => void;
  setKey: () => void;
}

/** Shape posted to the webview (and the webview's initial "ready" reply). */
export interface SidebarState {
  sessionList: Array<{ agent: string; sessionId: string; startedAt: string; lastAt: string; turns: number }>;
  session: SessionRecord | undefined;
  error?: string;
  hasKey: boolean;
  showTokens: boolean;
}

export class SidebarProvider implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | null = null;
  private activeIndex: number | null = null; // sessionList index, or null = most recent

  constructor(private readonly ctx: vscode.ExtensionContext, private readonly deps: SidebarDeps) {
    ctx.subscriptions.push(
      vscode.window.registerWebviewViewProvider("ax.panel", this)
    );
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = { enableScripts: true };
    view.webview.html = this.html(view.webview);
    view.webview.onDidReceiveMessage((m) => this.onMsg(m));
    this.push();
  }

  /** Push current store state to the webview. Call after every store change. */
  push(sessionError?: string): void {
    if (!this.view) return;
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
      })),
      session: session ?? undefined,
      error: sessionError,
      hasKey: this.deps.hasKey(),
      showTokens: this.deps.showTokens(),
    };
    this.view.webview.postMessage(state);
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
    // panel.html is fully self-contained (no external assets); keep the
    // webview locked down with a strict CSP.
    raw = raw.replace(
      "<head>",
      `<head>\n<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';">`
    );
    void webview;
    return raw;
  }
}

export type { SessionRecord, StoreShape };
