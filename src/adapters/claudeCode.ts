import * as fs from "fs";
import { TranscriptMessage, Turn } from "./types";

/**
 * Claude Code transcript parser.
 *
 * Transcripts live at ~/.claude/projects/<mangled-cwd>/<session-id>.jsonl.
 * Each line is a JSON event; the relevant ones have a `type` ("user" |
 * "assistant") and an Anthropic-shape `message` field:
 *   - user prompt:  content is a string, or a block array containing a `text` block
 *   - tool_result:  user line whose content array holds only `tool_result` blocks
 *   - assistant:    content array of `text` and/or `tool_use` blocks, plus `usage`
 *
 * The parser is a pure function over lines so it is trivially testable
 * against fixture files.
 */

interface ClaudeCodeLine {
  type?: string;
  message?: {
    role?: string;
    content?: unknown;
    usage?: { input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number };
  };
  sessionId?: string;
  cwd?: string;
  timestamp?: string;
}

function isPlainPrompt(content: unknown): content is string {
  return typeof content === "string" && content.trim().length > 0;
}

function promptTextFromBlocks(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const block of content) {
    if (block && typeof block === "object" && (block as { type?: string }).type === "text" && typeof (block as { text?: unknown }).text === "string") {
      parts.push((block as { text: string }).text);
    }
  }
  return parts.length > 0 ? parts.join("\n") : undefined;
}

/** Does this user line represent a human prompt (vs. a tool_result replay)? */
function isPromptLine(line: ClaudeCodeLine): boolean {
  if (line.type !== "user" || !line.message) return false;
  const c = line.message.content;
  if (isPlainPrompt(c)) return true;
  if (Array.isArray(c)) {
    // A prompt line may carry tool_result blocks alongside a real text block.
    // Prompt = has at least one text block. tool_result-only lines are not prompts.
    return c.some((b) => b && typeof b === "object" && (b as { type?: string }).type === "text");
  }
  return false;
}

const SUMMARY_LIMIT = 400;

function summarize(input: unknown): string {
  const s = JSON.stringify(input ?? {});
  return s.length > SUMMARY_LIMIT ? s.slice(0, SUMMARY_LIMIT) + "…" : s;
}

function toolResultsOf(content: unknown): string[] {
  if (!Array.isArray(content)) return [];
  const out: string[] = [];
  for (const block of content) {
    if (block && typeof block === "object" && (block as { type?: string }).type === "tool_result") {
      const inner = (block as { content?: unknown }).content;
      out.push(typeof inner === "string" ? inner.slice(0, 800) : summarize(inner).slice(0, 800));
    }
  }
  return out;
}

/**
 * Parse Claude Code JSONL lines and return the LAST completed turn:
 * the final user prompt plus every assistant/tool event after it.
 * Returns null when there is no prompt yet, or the file is unreadable.
 */
export function parseLastTurn(lines: string[], sessionIdHint?: string): Turn | null {
  const parsed: ClaudeCodeLine[] = [];
  for (const raw of lines) {
    const t = raw.trim();
    if (!t) continue;
    try {
      parsed.push(JSON.parse(t) as ClaudeCodeLine);
    } catch {
      // Malformed / partial line (file mid-write) — skip, never crash.
    }
  }

  // Find the last prompt line.
  let promptIdx = -1;
  for (let i = parsed.length - 1; i >= 0; i--) {
    if (isPromptLine(parsed[i])) {
      promptIdx = i;
      break;
    }
  }
  if (promptIdx === -1) return null;

  // Count human prompts before promptIdx to get the prompt index.
  let promptIndex = 0;
  for (let i = 0; i < promptIdx; i++) if (isPromptLine(parsed[i])) promptIndex++;

  const head = parsed[promptIdx];
  const promptText =
    (typeof head.message?.content === "string" ? head.message!.content : promptTextFromBlocks(head.message?.content)) ?? "";

  const messages: TranscriptMessage[] = [];
  let inputTokens = 0;
  let outputTokens = 0;
  let sawAssistantAfterPrompt = false;

  // The prompt message itself.
  messages.push({
    role: "user",
    text: promptText,
    isPrompt: true,
    timestamp: head.timestamp,
  });

  for (let i = promptIdx + 1; i < parsed.length; i++) {
    const line = parsed[i];
    if (!line.message) continue;
    const content = line.message.content;
    const isUser = line.type === "user" || line.message.role === "user";

    if (isUser) {
      const results = toolResultsOf(content);
      const text = promptTextFromBlocks(content);
      if (results.length > 0 || text) {
        messages.push({
          role: "user",
          text: text ?? "",
          isPrompt: false,
          toolResults: results,
          timestamp: line.timestamp,
        });
      }
      continue;
    }

    // Assistant line.
    sawAssistantAfterPrompt = true;
    const msg: TranscriptMessage = { role: "assistant", text: "", isPrompt: false, timestamp: line.timestamp };
    const toolUses: TranscriptMessage["toolUses"] = [];
    if (Array.isArray(content)) {
      for (const block of content) {
        if (block && typeof block === "object") {
          const b = block as { type?: string; text?: string; name?: string; input?: unknown };
          if (b.type === "text" && typeof b.text === "string") msg.text += b.text + "\n";
          if (b.type === "tool_use" && b.name) toolUses.push({ tool: b.name, inputSummary: summarize(b.input) });
        }
      }
    }
    if (toolUses.length > 0) msg.toolUses = toolUses;
    msg.text = msg.text.trim();
    const usage = line.message.usage;
    if (usage) {
      inputTokens += usage.input_tokens ?? 0;
      outputTokens += usage.output_tokens ?? 0;
      msg.usage = { inputTokens: usage.input_tokens ?? 0, outputTokens: usage.output_tokens ?? 0 };
    }
    if (msg.text || toolUses.length > 0) messages.push(msg);
  }

  const turn: Turn = {
    agent: "claude-code",
    sessionId: head.sessionId ?? sessionIdHint ?? "unknown",
    promptIndex,
    prompt: promptText,
    messages,
    transcriptPath: sessionIdHint ?? "",
  };
  if (inputTokens > 0 || outputTokens > 0) {
    turn.totalUsage = { inputTokens, outputTokens };
  }

  // A "completed turn" requires the agent to have spoken after the prompt
  // (or at least one tool result). A prompt with no response yet is not a turn.
  if (!sawAssistantAfterPrompt && messages.length === 1) return null;
  return turn;
}

/** Read a Claude Code JSONL file and parse its last turn. */
export function parseLastTurnFromFile(path: string, sessionIdHint?: string): Turn | null {
  let raw: string;
  try {
    raw = fs.readFileSync(path, "utf8");
  } catch {
    return null;
  }
  return parseLastTurn(raw.split(/\r?\n/), sessionIdHint);
}
