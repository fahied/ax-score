import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import {
  bearerAuthorization,
  claudeSettingsFiles,
  claudeUserSettingsPath,
  pickEvaluatorAuth,
  readClaudeAuth,
} from "../out/adapters/claudeSettings.js";

const fixtures = fileURLToPath(new URL("fixtures/settings", import.meta.url));

test("claudeUserSettingsPath: ~/.claude/settings.json, or CLAUDE_CONFIG_DIR", () => {
  assert.equal(claudeUserSettingsPath("/home/me"), "/home/me/.claude/settings.json");
  assert.equal(
    claudeUserSettingsPath("/home/me", { CLAUDE_CONFIG_DIR: "/opt/claude" }),
    "/opt/claude/settings.json"
  );
});

test("claudeSettingsFiles: user then project then local", () => {
  const files = claudeSettingsFiles("/home/me", ["/proj"]);
  assert.deepEqual(files, [
    "/home/me/.claude/settings.json",
    "/proj/.claude/settings.json",
    "/proj/.claude/settings.local.json",
  ]);
});

test("readClaudeAuth: pulls AUTH_TOKEN, BASE_URL, MODEL from user settings", () => {
  const home = join(fixtures, "home");
  const auth = readClaudeAuth({ homeDir: home });
  assert.equal(auth.apiKey, "");
  assert.equal(auth.authToken, "sk-gateway");
  assert.equal(auth.baseUrl, "https://proxy.example/api");
  assert.equal(auth.model, "claude-haiku-4-5");
  assert.equal(auth.credentialVar, "ANTHROPIC_AUTH_TOKEN");
  assert.equal(auth.credentialFile, join(home, ".claude", "settings.json"));
});

test("readClaudeAuth: project local overrides user", () => {
  const home = join(fixtures, "home-key");
  const ws = join(fixtures, "ws");
  const auth = readClaudeAuth({ homeDir: home, workspaceDirs: [ws] });
  assert.equal(auth.apiKey, "sk-user");
  assert.equal(auth.authToken, "sk-local");
  assert.equal(auth.baseUrl, "https://gateway.local");
  assert.equal(auth.credentialVar, "ANTHROPIC_AUTH_TOKEN");
});

test("readClaudeAuth: missing or invalid files are ignored", () => {
  const home = join(fixtures, "invalid");
  const auth = readClaudeAuth({ homeDir: home });
  assert.equal(auth.apiKey, "");
  assert.equal(auth.authToken, "");
  assert.equal(auth.baseUrl, "");
});

test("pickEvaluatorAuth: Claude settings beat SecretStorage", () => {
  const picked = pickEvaluatorAuth(
    {
      apiKey: "",
      authToken: "sk-claude",
      baseUrl: "https://proxy.example",
      model: "",
      credentialFile: "/home/me/.claude/settings.json",
      credentialVar: "ANTHROPIC_AUTH_TOKEN",
    },
    { apiKey: "sk-secret", baseUrl: "https://api.anthropic.com" },
    "/home/me"
  );
  assert.equal(picked.apiKey, "");
  assert.equal(picked.authToken, "sk-claude");
  assert.equal(picked.baseUrl, "https://proxy.example");
  assert.equal(picked.source, "~/.claude/settings.json (ANTHROPIC_AUTH_TOKEN)");
});

test("pickEvaluatorAuth: falls back to SecretStorage when Claude has no key", () => {
  const picked = pickEvaluatorAuth(
    {
      apiKey: "",
      authToken: "",
      baseUrl: "https://proxy.example",
      model: "",
      credentialFile: "",
      credentialVar: "",
    },
    { apiKey: "sk-secret", baseUrl: "https://api.anthropic.com" }
  );
  assert.equal(picked.apiKey, "sk-secret");
  assert.equal(picked.authToken, "");
  assert.equal(picked.baseUrl, "https://api.anthropic.com");
  assert.equal(picked.source, "VS Code SecretStorage");
});

test("bearerAuthorization: prefixes once", () => {
  assert.equal(bearerAuthorization("sk-x"), "Bearer sk-x");
  assert.equal(bearerAuthorization("Bearer sk-x"), "Bearer sk-x");
  assert.equal(bearerAuthorization("bearer sk-x"), "bearer sk-x");
});
