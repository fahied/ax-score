import * as fs from "fs";
import * as path from "path";
import { TurnEvent } from "./types";

/**
 * Decoupling point between the hook (a separate Claude Code process) and
 * the extension host. The hook appends one JSON line to a file in
 * `<globalStorage>/inbox/pending/`; this watcher notices new files, turns
 * each line into a validated TurnEvent, and moves the file to
 * `inbox/processed/`. Survives extension reloads, no sockets.
 *
 * Event file shape (one per line):
 *   { "agent": "claude-code", "session_id": "...", "transcript_path": "...",
 *     "cwd": "...", "stop_hook_active": false, "occurred_at": "..." }
 */

const PENDING = "pending";
const PROCESSED = "processed";

export interface InboxWatcherOptions {
  inboxRoot: string; // <globalStorage>/inbox
  onEvent: (e: TurnEvent) => void;
  onLog?: (msg: string) => void;
}

function validate(evt: Record<string, unknown>): TurnEvent | null {
  if (!evt || typeof evt !== "object") return null;
  const agent = evt.agent;
  if (agent !== "claude-code" && agent !== "cursor") return null;
  // Claude Code events must point at a readable transcript; Cursor events
  // carry their payload inline (phase 5) and may omit transcript_path.
  if (agent === "claude-code" && typeof evt.transcript_path !== "string") return null;
  if (typeof evt.session_id !== "string") return null;
  return {
    agent,
    sessionId: evt.session_id,
    transcriptPath: typeof evt.transcript_path === "string" ? evt.transcript_path : "",
    cwd: typeof evt.cwd === "string" ? evt.cwd : undefined,
    // Ignore re-stops caused by our own hook (Claude Code re-fires Stop with
    // stop_hook_active when a stop was intercepted); re-evaluating would
    // duplicate scores.
    occurredAt: typeof evt.occurred_at === "string" ? evt.occurred_at : new Date().toISOString(),
  };
}

export class InboxWatcher {
  private readonly pendingDir: string;
  private readonly processedDir: string;
  private watcher: fs.FSWatcher | null = null;
  private debounce: NodeJS.Timeout | null = null;
  private stopped = true;

  constructor(private readonly opts: InboxWatcherOptions) {
    this.pendingDir = path.join(opts.inboxRoot, PENDING);
    this.processedDir = path.join(opts.inboxRoot, PROCESSED);
  }

  start(): void {
    fs.mkdirSync(this.pendingDir, { recursive: true });
    fs.mkdirSync(this.processedDir, { recursive: true });
    // Drain anything left from a previous session (reload while events piled up).
    this.sweep();
    this.watcher = fs.watch(this.pendingDir, () => this.debouncedSweep());
    this.stopped = false;
    this.opts.onLog?.(`inbox watching ${this.pendingDir}`);
  }

  stop(): void {
    this.stopped = true;
    if (this.watcher) {
      this.watcher.close();
      this.watcher = null;
    }
    if (this.debounce) {
      clearTimeout(this.debounce);
      this.debounce = null;
    }
  }

  isRunning(): boolean {
    return !this.stopped;
  }

  private debouncedSweep(): void {
    if (this.debounce) clearTimeout(this.debounce);
    // The hook writes a whole file synchronously, but a batch of events can
    // land near-simultaneously; settle briefly so one sweep sees them all.
    this.debounce = setTimeout(() => this.sweep(), 75);
  }

  private sweep(): void {
    let entries: string[];
    try {
      entries = fs.readdirSync(this.pendingDir);
    } catch {
      return;
    }
    for (const name of entries) {
      if (!name.endsWith(".jsonl")) continue;
      const file = path.join(this.pendingDir, name);
      let text = "";
      try {
        text = fs.readFileSync(file, "utf8");
      } catch {
        continue; // still being written / vanishing
      }
      const events: TurnEvent[] = [];
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          continue;
        }
        const evt = validate(parsed as Record<string, unknown>);
        if (evt && !(evt.agent === "claude-code" && (parsed as { stop_hook_active?: boolean }).stop_hook_active)) {
          events.push(evt);
        }
      }
      // Move out of pending whether or not we got valid events, so a bad
      // file can't block the directory forever.
      const dest = path.join(this.processedDir, `${Date.now()}-${name}`);
      try {
        fs.renameSync(file, dest);
      } catch {
        try {
          fs.unlinkSync(file);
        } catch {
          /* will be retried next sweep */
        }
      }
      for (const e of events) this.opts.onEvent(e);
    }
  }
}
