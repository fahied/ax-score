import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { claudeUserSettingsPath } from "./claudeSettings";

/**
 * `ax.installClaudeCodeHook` — writes the Claude Code Stop hook entry into
 * the user's ~/.claude/settings.json so turn completion reaches us without
 * any manual wiring.
 *
 * Layout (stable across dev + packaged installs):
 *   ~/.ax-score/ax-score-hook.js   (copied from the extension's bin/)
 *   ~/.ax-score/inbox/             (where the hook appends events)
 *
 * settings.json mutation rules:
 *   - the whole file is backed up to settings.json.ax-backup-<ts> first
 *   - the hook command carries a marker (".ax-score") so re-installs are
 *     idempotent (dedupe) and uninstalls are surgical
 */

const MARKER = "ax-score-hook.js";

export const AX_HOME = path.join(os.homedir(), ".ax-score");
export const INBOX_ROOT = path.join(AX_HOME, "inbox");

export function hookScriptPath(): string {
  return path.join(AX_HOME, "ax-score-hook.js");
}

export function hookCommand(): string {
  return `node ${hookScriptPath()}`;
}

export interface InstallResult {
  ok: boolean;
  message: string;
}

export function installClaudeCodeHook(extensionPath: string, log: (msg: string) => void): InstallResult {
  const settingsPath = claudeUserSettingsPath(os.homedir());

  // 1. Materialize the hook script at its stable location.
  const srcHook = path.join(extensionPath, "bin", "ax-score-hook.js");
  let srcText: string;
  try {
    srcText = fs.readFileSync(srcHook, "utf8");
  } catch (e) {
    return { ok: false, message: `Could not read the hook script at ${srcHook}: ${String(e)}` };
  }
  try {
    fs.mkdirSync(AX_HOME, { recursive: true });
    const existing = fs.existsSync(hookScriptPath()) ? fs.readFileSync(hookScriptPath(), "utf8") : null;
    if (existing !== srcText) fs.writeFileSync(hookScriptPath(), srcText);
    fs.chmodSync(hookScriptPath(), 0o755);
  } catch (e) {
    return { ok: false, message: `Could not write ${hookScriptPath()}: ${String(e)}` };
  }

  // 2. Merge the Stop hook into settings.json (with backup + dedupe).
  let settings: Record<string, unknown> = {};
  if (fs.existsSync(settingsPath)) {
    try {
      settings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    } catch {
      return {
        ok: false,
        message: `~/.claude/settings.json is not valid JSON — fix it first, then re-run install.`,
      };
    }
  } else {
    // Claude Code should have created it; if not, make the parent dir.
    try {
      fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    } catch {
      /* fall through — writing may still work if the dir appeared */
    }
  }

  const hooks = (settings.hooks ?? {}) as { Stop?: Array<Record<string, unknown>> };
  const cmd = hookCommand();
  const isOurs = (c: unknown): boolean => typeof c === "string" && c.includes(MARKER);

  let changed = false;
  // Claude Code's hook schema: Stop is an array of MATCHER objects, each
  // with an optional `matcher` regex and a `hooks` array of { type, command }.
  // (Earlier builds wrote the flat {type,command} shape, which Claude Code
  // silently ignores — clean those up so old installs self-heal.)
  const beforeFlat = hooks.Stop?.length ?? 0;
  hooks.Stop = (hooks.Stop ?? []).filter((e) => !(e.type === "command" && isOurs(e.command)));
  const healedFlat = hooks.Stop.length !== beforeFlat;
  const hasValidNested = hooks.Stop.some(
    (e) =>
      Array.isArray((e as { hooks?: unknown }).hooks) &&
      ((e as { hooks: Array<{ type?: string; command?: unknown }> }).hooks).some(
        (hh) => hh?.type === "command" && hh.command === cmd
      )
  );
  if (hasValidNested) {
    // Correctly installed already; just self-heal any flat leftovers.
    settings.hooks = hooks;
    if (healedFlat) {
      try {
        const backup = `${settingsPath}.ax-backup-${Date.now()}`;
        fs.copyFileSync(settingsPath, backup);
        log(`backed up settings to ${backup}`);
      } catch { /* settings already validated above */ }
      fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n");
      return {
        ok: true,
        message: `Self-healed ${settingsPath}: replaced the flat (ignored) hook entry with the nested form.`,
      };
    }
    return { ok: true, message: "Hook was already installed — no changes." };
  }
  // Remove stale nested entries of ours (pointing at an old path), then add.
  for (const entry of hooks.Stop) {
    const h = entry as { hooks?: Array<{ type?: string; command?: unknown }> };
    if (Array.isArray(h.hooks)) {
      const before = h.hooks.length;
      h.hooks = h.hooks.filter((hh) => !(hh && hh.type === "command" && isOurs(hh.command)));
      if (h.hooks.length !== before) changed = true;
      // Drop now-empty wrappers to keep settings tidy.
      if (h.hooks.length === 0) {
        hooks.Stop = (hooks.Stop ?? []).filter((e) => e !== entry);
        changed = true;
      }
    }
  }
  if (hooks.Stop.length === 0) {
    delete hooks.Stop;
  }
  hooks.Stop = hooks.Stop ?? [];
  // Nested form — Stop events have no matcher value; an entry is valid
  // with just a `hooks` array.
  hooks.Stop.push({ hooks: [{ type: "command", command: cmd }] });
  changed = true;
  settings.hooks = hooks;

  try {
    if (fs.existsSync(settingsPath)) {
      const backup = `${settingsPath}.ax-backup-${Date.now()}`;
      fs.copyFileSync(settingsPath, backup);
      log(`backed up settings to ${backup}`);
    }
    fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n");
  } catch (e) {
    return { ok: false, message: `Could not write ${settingsPath}: ${String(e)}` };
  }

  if (!changed) {
    return { ok: true, message: "Hook was already installed — no changes." };
  }
  return {
    ok: true,
    message: `Installed the AX Stop hook into ${settingsPath}. New Claude Code turns will be scored automatically (existing sessions may need a restart).`,
  };
}

/** Remove our hook entry; leave the user's other settings intact. */
export function uninstallClaudeCodeHook(): string {
  const settingsPath = claudeUserSettingsPath(os.homedir());
  if (!fs.existsSync(settingsPath)) return "No ~/.claude/settings.json — nothing to remove.";
  const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8")) as { hooks?: { Stop?: Array<Record<string, unknown>> } };
  let removed = false;
  // Also drop flat {type,command} entries the pre-fix 0.0.2 build wrote.
  const stops0 = settings.hooks?.Stop ?? [];
  const flatGone = stops0.filter((e) => e.type === "command" && typeof e.command === "string" && e.command.includes(MARKER));
  if (flatGone.length > 0) {
    settings.hooks!.Stop = stops0.filter((e) => !(e.type === "command" && typeof e.command === "string" && e.command.includes(MARKER)));
    removed = true;
  }
  for (const entry of settings.hooks?.Stop ?? []) {
    const h = entry as { hooks?: Array<{ type?: string; command?: unknown }> };
    if (Array.isArray(h.hooks)) {
      const before = h.hooks.length;
      h.hooks = h.hooks.filter((hh) => !(hh && hh.type === "command" && typeof hh.command === "string" && hh.command.includes(MARKER)));
      removed = removed || h.hooks.length !== before;
    }
  }
  if (removed) {
    const remaining = (settings.hooks?.Stop ?? []).filter((e) => {
      const h = e as { hooks?: unknown };
      return !Array.isArray(h.hooks) || h.hooks.length > 0;
    });
    if (remaining.length === 0) delete settings.hooks?.Stop;
    fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n");
  }
  return removed ? "Removed the AX hook from ~/.claude/settings.json." : "No AX hook entry found in settings.json.";
}
