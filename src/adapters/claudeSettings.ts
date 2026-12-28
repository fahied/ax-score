/**
 * Read Anthropic credentials and endpoint from Claude Code settings files.
 *
 * Claude Code stores evaluator-relevant config under `env` in, highest
 * precedence last:
 *   ~/.claude/settings.json
 *   <workspace>/.claude/settings.json
 *   <workspace>/.claude/settings.local.json
 *
 * Keys we care about:
 *   ANTHROPIC_API_KEY      → x-api-key
 *   ANTHROPIC_AUTH_TOKEN   → Authorization: Bearer (LLM gateways)
 *   ANTHROPIC_BASE_URL     → Messages API host
 *   ANTHROPIC_MODEL        → optional model id (AX Score still has its own
 *                            evaluator-model setting; this is a fallback)
 *
 * Pure Node — no `vscode` import — so unit tests can drive it with temp dirs.
 */

import * as fs from "fs";
import * as path from "path";

export interface ClaudeAuth {
  apiKey: string;
  authToken: string;
  baseUrl: string;
  model: string;
  /** Absolute path of the file that supplied the credential, or "". */
  credentialFile: string;
  /** Env var name that supplied the credential, or "". */
  credentialVar: string;
}

export interface EvaluatorAuth {
  apiKey: string;
  authToken: string;
  baseUrl: string;
  /** Human-readable source for logs (never includes the secret). */
  source: string;
}

interface ClaudeSettingsFile {
  env?: Record<string, unknown>;
  model?: unknown;
}

export function claudeConfigDir(
  homeDir: string,
  env: NodeJS.Dict<string> = process.env
): string {
  const override = env.CLAUDE_CONFIG_DIR?.trim();
  return override ? override : path.join(homeDir, ".claude");
}

export function claudeUserSettingsPath(
  homeDir: string,
  env: NodeJS.Dict<string> = process.env
): string {
  return path.join(claudeConfigDir(homeDir, env), "settings.json");
}

/** Settings files in Claude Code precedence order, lowest first. */
export function claudeSettingsFiles(
  homeDir: string,
  workspaceDirs: string[] = [],
  env: NodeJS.Dict<string> = process.env
): string[] {
  const files = [claudeUserSettingsPath(homeDir, env)];
  for (const ws of workspaceDirs) {
    files.push(path.join(ws, ".claude", "settings.json"));
    files.push(path.join(ws, ".claude", "settings.local.json"));
  }
  return files;
}

function readJson(file: string): ClaudeSettingsFile | null {
  try {
    if (!fs.existsSync(file)) return null;
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as ClaudeSettingsFile;
  } catch {
    return null;
  }
}

function envString(env: Record<string, unknown> | undefined, key: string): string {
  const v = env?.[key];
  return typeof v === "string" ? v.trim() : "";
}

export function readClaudeAuth(opts: {
  homeDir: string;
  workspaceDirs?: string[];
  env?: NodeJS.Dict<string>;
}): ClaudeAuth {
  const files = claudeSettingsFiles(opts.homeDir, opts.workspaceDirs ?? [], opts.env);
  let apiKey = "";
  let authToken = "";
  let baseUrl = "";
  let model = "";
  let credentialFile = "";
  let credentialVar = "";

  for (const file of files) {
    const json = readJson(file);
    if (!json) continue;
    const nextApiKey = envString(json.env, "ANTHROPIC_API_KEY");
    const nextAuth = envString(json.env, "ANTHROPIC_AUTH_TOKEN");
    const nextBase = envString(json.env, "ANTHROPIC_BASE_URL");
    const nextModelEnv = envString(json.env, "ANTHROPIC_MODEL");
    if (nextApiKey) {
      apiKey = nextApiKey;
      credentialFile = file;
      credentialVar = "ANTHROPIC_API_KEY";
    }
    if (nextAuth) {
      authToken = nextAuth;
      if (!nextApiKey) {
        credentialFile = file;
        credentialVar = "ANTHROPIC_AUTH_TOKEN";
      }
    }
    if (nextBase) baseUrl = nextBase;
    if (nextModelEnv) model = nextModelEnv;
    else if (typeof json.model === "string" && json.model.trim()) model = json.model.trim();
  }

  return { apiKey, authToken, baseUrl, model, credentialFile, credentialVar };
}

/** Claude settings win over a VS Code–stored key so the same proxy/key as Claude Code is used. */
export function pickEvaluatorAuth(
  claude: ClaudeAuth,
  fallback: { apiKey: string; baseUrl: string },
  homeDir?: string
): EvaluatorAuth {
  const hasClaudeCred = Boolean(claude.apiKey || claude.authToken);
  if (hasClaudeCred) {
    const shown = homeDir && claude.credentialFile.startsWith(homeDir)
      ? "~" + claude.credentialFile.slice(homeDir.length)
      : claude.credentialFile || "Claude Code settings";
    return {
      apiKey: claude.apiKey,
      authToken: claude.authToken,
      baseUrl: claude.baseUrl || fallback.baseUrl,
      source: `${shown} (${claude.credentialVar})`,
    };
  }
  return {
    apiKey: fallback.apiKey,
    authToken: "",
    baseUrl: fallback.baseUrl,
    source: fallback.apiKey ? "VS Code SecretStorage" : "none",
  };
}

export function hasClaudeCredential(auth: ClaudeAuth): boolean {
  return Boolean(auth.apiKey || auth.authToken);
}

/** Format Authorization from ANTHROPIC_AUTH_TOKEN without double-prefixing Bearer. */
export function bearerAuthorization(token: string): string {
  const t = token.trim();
  return /^bearer\s+/i.test(t) ? t : `Bearer ${t}`;
}
