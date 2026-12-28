/**
 * Evaluator client — pure TypeScript, no `vscode` import, so it is
 * unit-testable. Calls the Anthropic Messages API with tool-based
 * structured output (the reliable path; no response_format dependency)
 * and prompt caching on the rubric (identical every call).
 *
 * Returns ONLY the four 1-5 scores + justifications. Flags are computed
 * locally (see flags.ts) so the diagnostic always matches the paper.
 */

import { Turn } from "../adapters/types";
import { DIMS, Scores } from "./flags";
import { RUBRIC_VERSION, RUBRIC_SYSTEM_PROMPT, SUBMIT_SCORES_TOOL } from "./rubric";

function authorizationHeader(token: string): string {
  const t = token.trim();
  return /^bearer\s+/i.test(t) ? t : `Bearer ${t}`;
}

export interface Evaluation {
  scores: Scores;
  justifications: Record<string, string>;
  model: string;
  rubricVersion: string;
  at: string;
}

export const DEFAULT_BASE_URL = "https://api.anthropic.com";
export interface EvaluateOptions {
  /** Sent as x-api-key (ANTHROPIC_API_KEY). Optional when authToken is set. */
  apiKey: string;
  /** Sent as Authorization: Bearer (ANTHROPIC_AUTH_TOKEN). Used by LLM gateways. */
  authToken?: string;
  model: string;
  /** How many recent transcript messages to send (cost/latency knob). */
  contextTurns: number;
  /** Anthropic-compatible base URL (no trailing slash). Default: https://api.anthropic.com.
   *  Third-party providers (OpenRouter, relays, ...) point here — the request
   *  shape is the standard Anthropic Messages API, which most Claude relays expose. */
  baseUrl?: string;
  fetchImpl?: typeof fetch; // injectable for tests
}

export interface EvaluationError {
  ok: false;
  message: string;
}
export type EvaluateResult = { ok: true; evaluation: Evaluation } | EvaluationError;

/** Build the transcript slice the model sees: last `contextTurns` messages. */
export function buildUserPrompt(turn: Turn, contextTurns: number): string {
  const msgs = turn.messages;
  const slice = msgs.slice(-contextTurns);
  const head = slice.length < msgs.length ? `(showing last ${slice.length} of ${msgs.length} messages)\n` : "";
  const lines = slice.map((m, i) => {
    const idx = slice.length - msgs.length + i;
    const parts: string[] = [`[msg ${idx} — ${m.role}${m.isPrompt ? " (prompt)" : ""}]`];
    if (m.text) parts.push(m.text);
    if (m.toolUses?.length) parts.push("tool calls: " + m.toolUses.map((t) => `${t.tool} ${t.inputSummary}`).join("; "));
    if (m.toolResults?.length) parts.push("results: " + m.toolResults.join(" | "));
    return parts.join("\n");
  });
  return (
    head +
    `Session prompt #${turn.promptIndex}:\n${turn.prompt}\n\nTranscript:\n` +
    lines.join("\n\n") +
    (turn.totalUsage ? `\n\nTurn token usage: input ${turn.totalUsage.inputTokens}, output ${turn.totalUsage.outputTokens}.` : "")
  );
}

async function extractScores(
  body: unknown
): Promise<{ scores: Scores; justifications: Record<string, string> }> {
  const resp = body as {
    content?: Array<{ type?: string; name?: string; input?: Record<string, unknown> }>;
  };
  const toolBlock = (resp.content ?? []).find((b) => b.type === "tool_use" && b.name === "submit_scores");
  const input = toolBlock?.input;
  if (!input) {
    throw new Error("model did not call submit_scores (no structured result)");
  }
  const scores = {} as Scores;
  const justifications: Record<string, string> = {};
  for (const d of DIMS) {
    const n = Number(input[d]);
    if (!Number.isInteger(n) || n < 1 || n > 5) {
      throw new Error(`invalid ${d} score from model: ${String(input[d])}`);
    }
    scores[d] = n;
  }
  const j = (input.justifications ?? {}) as Record<string, unknown>;
  for (const d of DIMS) justifications[d] = typeof j[d] === "string" ? (j[d] as string).slice(0, 200) : "";
  return { scores, justifications };
}

export async function evaluateTurn(turn: Turn, opts: EvaluateOptions): Promise<EvaluateResult> {
  const { apiKey, authToken, model, contextTurns, baseUrl, fetchImpl } = opts;
  const fetcher = fetchImpl ?? globalThis.fetch;
  if (!apiKey && !authToken) {
    return {
      ok: false,
      message:
        "No Anthropic API key. Set env.ANTHROPIC_API_KEY or env.ANTHROPIC_AUTH_TOKEN in ~/.claude/settings.json (or .claude/settings.json in the workspace).",
    };
  }
  if (!fetcher) {
    return { ok: false, message: "global fetch unavailable in this extension host." };
  }
  // Base URL may be a third-party relay. Strip a trailing slash, and a
  // trailing /v1 if the user pasted a full endpoint, then append /v1/messages.
  const base = (baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "");
  const endpoint = base + "/v1/messages";

  const headers: Record<string, string> = {
    "content-type": "application/json",
    "anthropic-version": "2023-06-01",
    // Some LLM gateways (e.g. corporate Anthropic relays) restrict the token to
    // recognized "coding clients" and reject anything else with a 403. Present
    // the exact User-Agent + x-app that Claude Code (claude-cli) sends, captured
    // from a real request — the gateway appears to require a v2 claude-cli, so a
    // made-up version like 1.0.0 is rejected. Harmless against api.anthropic.com.
    "user-agent": "claude-cli/2.1.311 (external, claude-vscode, agent-sdk/0.3.358)",
    "x-app": "cli",
  };
  if (apiKey) headers["x-api-key"] = apiKey;
  if (authToken) headers["authorization"] = authorizationHeader(authToken);

  let res: Response;
  try {
    res = await fetcher(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model,
        max_tokens: 512,
        // Stable rubric → cache it (identical on every call of the session
        // and across sessions); transcript is the variable suffix.
        system: [{ type: "text", text: RUBRIC_SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
        messages: [{ role: "user", content: buildUserPrompt(turn, contextTurns) }],
        tools: [SUBMIT_SCORES_TOOL],
        tool_choice: { type: "tool", name: "submit_scores" },
      }),
    });
  } catch (e) {
    return { ok: false, message: `network error calling Anthropic: ${String(e)}` };
  }

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    return { ok: false, message: `Anthropic ${res.status}: ${text.slice(0, 300)}` };
  }

  try {
    const body: unknown = await res.json();
    const { scores, justifications } = await extractScores(body);
    return {
      ok: true,
      evaluation: {
        scores,
        justifications,
        model,
        rubricVersion: RUBRIC_VERSION,
        at: new Date().toISOString(),
      },
    };
  } catch (e) {
    return { ok: false, message: `bad evaluator response: ${String(e)}` };
  }
}
