// Evaluator client: mocked fetch — assert the request shape and that the
// returned scores flow through cleanly. No real API, no key needed.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  evaluateTurn,
  buildUserPrompt,
} from "../out/evaluator/client.js";

const fakeTurn = {
  agent: "claude-code",
  sessionId: "s-test",
  promptIndex: 0,
  prompt: "Fix the flaky test in src/util/date.ts",
  messages: [
    { role: "user", text: "Fix the flaky test", isPrompt: true },
    {
      role: "assistant",
      text: "Let me look.",
      isPrompt: false,
      toolUses: [{ tool: "Read", inputSummary: '{"file_path":"..."}' }],
    },
    { role: "user", text: "", isPrompt: false, toolResults: ["..."] },
    { role: "assistant", text: "Done.", isPrompt: false },
  ],
  transcriptPath: "/tmp/s-test.jsonl",
  totalUsage: { inputTokens: 1000, outputTokens: 90 },
};

/** Build a fetch mock that captures the request and returns a canned tool result. */
function mockFetch({ scores, toolName = "submit_scores" } = {}) {
  let captured = null;
  const fetchImpl = async (url, init) => {
    captured = { url, init };
    return new Response(
      JSON.stringify({
        content: [
          {
            type: "tool_use",
            name: toolName,
            input: {
              clarity: scores ?? 4,
              actionability: scores ?? 3,
              fidelity: scores ?? 4,
              efficiency: scores ?? 5,
              justifications: {
                clarity: "clear objective",
                actionability: "criteria present",
                fidelity: "consistent",
                efficiency: "no wasted search",
              },
            },
          },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  };
  return { fetchImpl, getCaptured: () => captured };
}

test("request carries rubric system + transcript + submit_scores tool", async () => {
  const { fetchImpl, getCaptured } = mockFetch();
  const res = await evaluateTurn(fakeTurn, {
    apiKey: "sk-test",
    model: "test-model",
    contextTurns: 8,
    fetchImpl,
  });
  assert.equal(res.ok, true);
  const body = JSON.parse(getCaptured().init.body);
  assert.equal(body.model, "test-model");
  // system is a cached block containing the rubric
  assert.ok(Array.isArray(body.system));
  assert.match(body.system[0].text, /CAFE/i);
  assert.equal(body.system[0].cache_control.type, "ephemeral");
  // transcript in user message
  assert.match(body.messages[0].content, /Fix the flaky test/);
  // structured output via tool
  assert.equal(body.tools[0].name, "submit_scores");
  assert.equal(body.tool_choice.name, "submit_scores");
  assert.equal(getCaptured().init.headers["x-api-key"], "sk-test");
  assert.equal(getCaptured().init.headers["authorization"], undefined);
  assert.equal(
    getCaptured().init.headers["user-agent"],
    "claude-cli/2.1.311 (external, claude-vscode, agent-sdk/0.3.358)"
  );
  assert.equal(getCaptured().init.headers["x-app"], "cli");
  // scores round-trip
  assert.deepEqual(res.evaluation.scores, {
    clarity: 4,
    actionability: 3,
    fidelity: 4,
    efficiency: 5,
  });
  assert.equal(res.evaluation.rubricVersion, "v1");
  assert.equal(res.evaluation.model, "test-model");
});

test("no API key -> structured error, no fetch", async () => {
  const res = await evaluateTurn(fakeTurn, {
    apiKey: "",
    model: "test-model",
    contextTurns: 8,
  });
  assert.equal(res.ok, false);
  assert.match(res.message, /No Anthropic API key/);
  assert.match(res.message, /settings\.json/);
});

test("authToken-only: Authorization Bearer, no x-api-key", async () => {
  const { fetchImpl, getCaptured } = mockFetch();
  const res = await evaluateTurn(fakeTurn, {
    apiKey: "",
    authToken: "sk-gateway",
    model: "test-model",
    contextTurns: 8,
    fetchImpl,
  });
  assert.equal(res.ok, true);
  const headers = getCaptured().init.headers;
  assert.equal(headers["authorization"], "Bearer sk-gateway");
  assert.equal(headers["x-api-key"], undefined);
});

test("authToken already prefixed with Bearer is not doubled", async () => {
  const { fetchImpl, getCaptured } = mockFetch();
  await evaluateTurn(fakeTurn, {
    apiKey: "",
    authToken: "Bearer sk-gateway",
    model: "m",
    contextTurns: 8,
    fetchImpl,
  });
  assert.equal(getCaptured().init.headers["authorization"], "Bearer sk-gateway");
});

test("non-2xx -> error with status", async () => {
  const badFetch = async () =>
    new Response("rate limited", { status: 429 });
  const res = await evaluateTurn(fakeTurn, {
    apiKey: "sk-test",
    model: "m",
    contextTurns: 8,
    fetchImpl: badFetch,
  });
  assert.equal(res.ok, false);
  assert.match(res.message, /429/);
});

test("model that skips submit_scores -> bad-response error", async () => {
  const noTool = async () =>
    new Response(JSON.stringify({ content: [{ type: "text", text: "…" }] }), {
      status: 200,
    });
  const res = await evaluateTurn(fakeTurn, {
    apiKey: "sk-test",
    model: "m",
    contextTurns: 8,
    fetchImpl: noTool,
  });
  assert.equal(res.ok, false);
  assert.match(res.message, /submit_scores|bad evaluator/);
});

test("out-of-range score -> rejected", async () => {
  const { fetchImpl } = mockFetch({ scores: 9 });
  const res = await evaluateTurn(fakeTurn, {
    apiKey: "sk-test",
    model: "m",
    contextTurns: 8,
    fetchImpl,
  });
  assert.equal(res.ok, false);
  assert.match(res.message, /invalid|bad evaluator/);
});

test("buildUserPrompt: slices to contextTurns and marks the head", () => {
  const many = {
    ...fakeTurn,
    messages: Array.from({ length: 20 }, (_, i) => ({
      role: i % 2 ? "assistant" : "user",
      text: `m${i}`,
      isPrompt: false,
    })),
  };
  const p = buildUserPrompt(many, 8);
  assert.match(p, /showing last 8 of 20/);
  assert.match(p, /m12/); // first of the slice (20-8)
  assert.doesNotMatch(p, /m0/);
});

test("baseUrl: uses the configured relay endpoint", async () => {
  let captured = null;
  const fetchImpl = async (url, init) => {
    captured = url;
    return new Response(
      JSON.stringify({
        content: [
          {
            type: "tool_use",
            name: "submit_scores",
            input: {
              clarity: 3,
              actionability: 3,
              fidelity: 3,
              efficiency: 3,
              justifications: { clarity: "", actionability: "", fidelity: "", efficiency: "" },
            },
          },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  };
  const res = await evaluateTurn(fakeTurn, {
    apiKey: "sk-relay",
    model: "claude-sonnet-4-5",
    contextTurns: 8,
    baseUrl: "https://my-relay.example.com/",
    fetchImpl,
  });
  assert.equal(res.ok, true);
  assert.equal(captured, "https://my-relay.example.com/v1/messages");
});

test("baseUrl: default endpoint when unset", async () => {
  let captured = null;
  const fetchImpl = async (url, init) => {
    captured = url;
    return new Response(
      JSON.stringify({
        content: [
          {
            type: "tool_use",
            name: "submit_scores",
            input: {
              clarity: 3,
              actionability: 3,
              fidelity: 3,
              efficiency: 3,
              justifications: {},
            },
          },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  };
  const res = await evaluateTurn(fakeTurn, {
    apiKey: "sk",
    model: "m",
    contextTurns: 8,
    fetchImpl,
  });
  assert.equal(res.ok, true);
  assert.equal(captured, "https://api.anthropic.com/v1/messages");
});
