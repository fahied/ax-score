/**
 * Score store — per-session baseline + append-only history.
 *
 * Persisted to <globalStorage>/ax-scores.json. Pure data (no `vscode`
 * import) so the shape is unit-testable; the file I/O is injected.
 */

import { Scores } from "../evaluator/flags";
import { Evaluation } from "../evaluator/client";

export interface ScoredTurn {
  /** agent + promptIndex uniquely identify a turn within a session. */
  agent: string;
  promptIndex: number;
  prompt: string;
  evaluation: Evaluation;
  /** The baseline that was in force when flags were computed. */
  baseline: Scores;
  /** Flags as computed at store time (deterministic; re-derivable). */
  flags: { any: boolean; per: Record<string, { flag: boolean; reason: string | null; delta: number }> };
  /** tokens used by the turn, if the transcript carried usage. */
  tokens?: { input: number; output: number };
}

export interface SessionRecord {
  sessionId: string;
  agent: string;
  startedAt: string;
  lastAt: string;
  /** Working directory the session ran in (first write wins). */
  project?: string;
  /** Scores of the session's FIRST evaluated prompt (for first-turn baseline). */
  firstTurnScores?: Scores;
  turns: ScoredTurn[];
}

/** Keyed by sessionId. */
export type StoreShape = Record<string, SessionRecord>;

export interface StoreIO {
  load(): StoreShape;
  save(shape: StoreShape): void;
}

/** In-memory store; used in tests. */
export class MemoryStore implements StoreIO {
  shape: StoreShape = {};
  load(): StoreShape {
    return this.shape;
  }
  save(s: StoreShape): void {
    this.shape = s;
  }
}

/**
 * One instance per extension activation.
 *
 * `recordTurn` is the single write entry point: it fixes the first-turn
 * baseline, appends the scored turn, persists, and notifies `onUpdate`.
 */
export class ScoreStore {
  constructor(
    private io: StoreIO,
    private onUpdate?: (session: SessionRecord) => void
  ) {}

  private all(): StoreShape {
    return this.io.load();
  }

  listSessions(): SessionRecord[] {
    return Object.values(this.all()).sort((a, b) => b.lastAt.localeCompare(a.lastAt));
  }

  getSession(sessionId: string): SessionRecord | undefined {
    return this.all()[sessionId];
  }

  recordTurn(
    session: string,
    agent: string,
    promptIndex: number,
    prompt: string,
    evaluation: Evaluation,
    baseline: Scores,
    flags: { any: boolean; per: Record<string, { flag: boolean; reason: string | null; delta: number }> },
    tokens?: { input: number; output: number },
    project?: string
  ): SessionRecord {
    const shape = this.all();
    const now = new Date().toISOString();
    let rec = shape[session];
    if (!rec) {
      rec = { sessionId: session, agent, startedAt: now, lastAt: now, turns: [] };
      shape[session] = rec;
    }
    if (project) rec.project = project;
    if (!rec.firstTurnScores) rec.firstTurnScores = evaluation.scores;
    rec.lastAt = now;
    rec.turns.push({
      agent,
      promptIndex,
      prompt: prompt.slice(0, 200),
      evaluation,
      baseline,
      flags,
      tokens,
    });
    this.io.save(shape);
    this.onUpdate?.(rec);
    return rec;
  }
}
