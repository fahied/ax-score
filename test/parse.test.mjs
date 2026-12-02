// Transcript parser: Claude Code JSONL fixture -> last completed turn.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseLastTurn } from "../out/adapters/claudeCode.js";

const fixture = readFileSync(
  fileURLToPath(new URL("fixtures/claude-sample.jsonl", import.meta.url)),
  "utf8"
);

test("extracts the LAST prompt as the active turn", () => {
  const t = parseLastTurn(fixture.split(/\r?\n/), "s-001");
  assert.ok(t, "expected a turn");
  // The fixture's last prompt is "Now also update the CHANGELOG for it"
  assert.equal(t.prompt, "Now also update the CHANGELOG for it");
  // It is the 2nd human prompt (index 1, 0-based)
  assert.equal(t.promptIndex, 1);
  assert.equal(t.sessionId, "s-001");
  assert.equal(t.agent, "claude-code");
});

test("turn messages: prompt + tool calls + results + final text", () => {
  const t = parseLastTurn(fixture.split(/\r?\n/), "s-001");
  // prompt msg + (tool_use) + (tool_result) + final assistant
  assert.ok(t.messages.length >= 3, "expected prompt + assistant activity");
  assert.equal(t.messages[0].role, "user");
  assert.equal(t.messages[0].isPrompt, true);
  // last message is the assistant's final text
  assert.equal(t.messages.at(-1).role, "assistant");
  assert.match(t.messages.at(-1).text, /CHANGELOG/);
});

test("accumulates token usage across the turn", () => {
  const t = parseLastTurn(fixture.split(/\r?\n/), "s-001");
  assert.ok(t.totalUsage, "expected totalUsage");
  // Only messages after the last prompt count: tu3 (1500/120) + final (1520/40)
  assert.equal(t.totalUsage.inputTokens, 3020);
  assert.equal(t.totalUsage.outputTokens, 160);
});

test("no prompt yet -> null (not a completed turn)", () => {
  const onlyAssistant = [
    JSON.stringify({
      type: "assistant",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "hi" }],
      },
    }),
  ];
  assert.equal(parseLastTurn(onlyAssistant), null);
});

test("prompt with no response yet -> null", () => {
  const lines = [
    JSON.stringify({ type: "user", message: { role: "user", content: "do X" } }),
  ];
  assert.equal(parseLastTurn(lines), null);
});

test("malformed line is skipped, never crashes", () => {
  const lines = [
    JSON.stringify({ type: "user", message: { role: "user", content: "do X" } }),
    "{ not valid json",
    JSON.stringify({
      type: "assistant",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "done" }],
      },
    }),
  ];
  const t = parseLastTurn(lines, "s-x");
  assert.ok(t);
  assert.equal(t.prompt, "do X");
});
