import * as vscode from "vscode";
import type { Dim } from "./evaluator/flags";

export type BaselineMode = "clean" | "first-turn" | "manual";

export interface Settings {
  enabled: boolean;
  evaluatorModel: string;
  /** Anthropic-compatible base URL (for third-party relays/proxies). */
  anthropicBaseUrl: string;
  contextTurns: number;
  baselineMode: BaselineMode;
  /** Raw "4,3,5,4" string for manual-baseline mode. */
  manualBaselineStr: string;
  claudeCodeEnabled: boolean;
  showTokenCost: boolean;
}

/** SecretStorage key for the Anthropic API key (never in plaintext config). */
export const API_KEY_SECRET = "ax.anthropicApiKey";
export function readSettings(): Settings {
  const c = vscode.workspace.getConfiguration("ax");
  return {
    enabled: c.get<boolean>("enabled", false),
    evaluatorModel: c.get<string>("evaluatorModel", "claude-sonnet-4-5"),
    anthropicBaseUrl: c.get<string>("anthropicBaseUrl", "https://api.anthropic.com"),
    contextTurns: c.get<number>("contextTurns", 8),
    baselineMode: (c.get<BaselineMode>("baselineMode", "clean") as BaselineMode),
    manualBaselineStr: c.get<string>("manualBaseline", "3,3,3,3"),
    claudeCodeEnabled: c.get<boolean>("claudeCode.enabled", false),
    showTokenCost: c.get<boolean>("showTokenCost", false),
  };
}

/** "4,3,5,4" → per-dimension baseline. Falls back to 3 (the clean reference). */
export function parseManualBaseline(s: string): Record<Dim, number> {
  const dims: Dim[] = ["clarity", "actionability", "fidelity", "efficiency"];
  const parts = s.split(",").map((p) => p.trim());
  const out: Record<Dim, number> = { clarity: 3, actionability: 3, fidelity: 3, efficiency: 3 };
  dims.forEach((d, i) => {
    const n = Number(parts[i]);
    if (Number.isFinite(n)) out[d] = Math.min(5, Math.max(1, Math.round(n)));
  });
  return out;
}

/** Read the Anthropic key from SecretStorage ("" when unset). */
export async function getApiKey(secrets: vscode.SecretStorage): Promise<string> {
  const k = await secrets.get(API_KEY_SECRET);
  return k ?? "";
}
