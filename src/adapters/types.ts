/**
 * Agent-agnostic adapter contracts.
 *
 * An adapter's only job: detect "a turn just completed" and produce the
 * transcript for that turn. Everything downstream (evaluator, flags,
 * store, UI) consumes Turn and knows nothing about the agent.
 */

export type AgentKind = "claude-code" | "cursor";

export interface ToolUseRef {
  tool: string;
  /** Truncated JSON of the tool input — enough for the evaluator to judge context friction, not an echo of the full input. */
  inputSummary: string;
}

export interface TranscriptMessage {
  role: "user" | "assistant";
  /** Flattened text content (user prompt text, or assistant narration). */
  text: string;
  isPrompt: boolean;
  toolUses?: ToolUseRef[];
  toolResults?: string[];
  usage?: { inputTokens: number; outputTokens: number };
  timestamp?: string;
}

export interface Turn {
  agent: AgentKind;
  sessionId: string;
  /** 0-based index of this prompt among the session's user prompts. */
  promptIndex: number;
  /** The user prompt that started this turn. */
  prompt: string;
  /** The prompt plus the agent's subsequent tool calls/results and final response. */
  messages: TranscriptMessage[];
  transcriptPath: string;
  totalUsage?: { inputTokens: number; outputTokens: number };
}

/** Emitted by an adapter the moment a turn completes. */
export interface TurnEvent {
  agent: AgentKind;
  sessionId: string;
  transcriptPath: string;
  cwd?: string;
  occurredAt: string;
}
