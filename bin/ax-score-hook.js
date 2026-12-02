#!/usr/bin/env node
/**
 * AX Score — Claude Code hook entrypoint (plain JS, no deps).
 *
 * Installed by `ax.installClaudeCodeHook` into ~/.claude/settings.json as a
 * Stop hook. On every agent turn completion Claude Code writes a JSON blob
 * to this process's stdin:
 *   { "session_id", "transcript_path", "cwd", "stop_hook_active", ... }
 *
 * The hook appends ONE JSON line to <inbox>/pending/turn-<ts>.jsonl and
 * exits immediately — it must never block the agent. The extension's
 * inbox watcher picks the line up, parses the transcript, and scores it.
 *
 * Inbox location: ~/.ax-score/inbox (stable across dev (F5) and packaged
 * installs — deliberately NOT in the extension's globalStorage, whose path
 * changes between the two).
 */
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const INBOX_DIR = process.env.AX_INBOX_DIR || path.join(os.homedir(), ".ax-score", "inbox");

function main() {
  let input = "";
  process.stdin.on("data", (d) => (input += d));
  process.stdin.on("end", () => {
    let payload = {};
    try {
      payload = JSON.parse(input || "{}");
    } catch {
      // Never crash Claude Code's stop flow — but don't emit a garbage event either.
      return;
    }
    const event = {
      agent: "claude-code",
      session_id: payload.session_id,
      transcript_path: payload.transcript_path,
      cwd: payload.cwd,
      stop_hook_active: Boolean(payload.stop_hook_active),
      hook_event_name: payload.hook_event_name,
      occurred_at: new Date().toISOString(),
    };
    try {
      const pendingDir = path.join(INBOX_DIR, "pending");
      fs.mkdirSync(pendingDir, { recursive: true });
      const file = path.join(pendingDir, `turn-${Date.now()}-${process.pid}.jsonl`);
      fs.appendFileSync(file, JSON.stringify(event) + "\n");
    } catch {
      // Inbox unwritable (permissions etc.) — stay silent; the extension
      // degrades to "no turn captured", which is the spec'd failure mode.
    }
  });
}

main();
