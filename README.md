# AX Score

A VS Code extension that scores the **context quality** of coding-agent turns and
shows the result in a status-bar chip and a sidebar panel.

It implements the **CAFE** dimensions from the Agent Experience (AX) paper —
**Clarity, Actionability, Fidelity, Efficiency** — to answer one question per
agent turn: *did the information the agent received support proceeding with the
task?* You watch your own sessions and see, per turn, where the context you are
handing your agent is the bottleneck rather than the model.

### Based on

The rubric and diagnostic-flag formula in this tool are adapted from:

> Gratiana Fu, Josh Beitler, and Brian Houck.
> **"DevEx is for Humans, AX is for Agents: Measuring Context Health in
> Agentic Software Work."** arXiv:2611.33480 (2026).
> https://arxiv.org/abs/2611.33480

In particular: the CAFE dimensions (Clarity, Actionability, Fidelity,
Efficiency), the 1–5 friction scale with 3 as the normal baseline, and the
diagnostic flag `F = 1[score < 3 OR baseline − score ≥ 2]`
(`src/evaluator/flags.ts`). See [CREDITS.md](CREDITS.md) for full attribution.

## How it works

```
Claude Code Stop hook ──▶ ~/.ax-score/inbox/pending/ ──▶ InboxWatcher (fs.watch)
        (bin/ax-score-hook.js)                              │
                                                             ▼
transcript (JSONL) ──▶ parseLastTurn() ──▶ serial eval queue ──▶ LLM evaluator
                                                             (Anthropic Messages API
                                                              or any compatible relay)
                                                             │
                            diagnostic flags ◀── CAFE scores ◀┘
                                                             │
                              status bar + sidebar webview ◀──┴──▶ score store
                                                                    (globalStorage, JSON)
```

- **The hook** (`bin/ax-score-hook.js`) is a plain-Node Claude Code `Stop` hook
  installed into `~/.claude/settings.json` by the `AX Score: Install Claude
  Code Hook` command. On each agent turn it appends one JSON event to an inbox
  directory and exits immediately — it never blocks the agent.
- **The extension** watches the inbox, parses the completed turn from the
  transcript file, and sends it (plus the last N messages) to an LLM evaluator
  using a locked-in CAFE rubric (`src/evaluator/rubric.ts`). Scores come back
  via a `submit_scores` tool call.
- **Flags are deterministic** (`src/evaluator/flags.ts`): a dimension is flagged
  when `score < 3` (absolute deficiency) or `baseline - score >= 2`
  (relative decline). No LLM is involved in flag computation.
- **Everything is persisted** to the extension's global storage, so scores
  survive reloads and can be re-flagged against a changed baseline without
  re-calling the API.

## Getting started

1. Install the extension (marketplace or `npm run package` → `.vsix`).
2. AX Score reads the evaluator credential from Claude Code settings — the
   same files `claude` uses — and does **not** prompt for a key:
   - `~/.claude/settings.json` (user)
   - `<workspace>/.claude/settings.json` (project)
   - `<workspace>/.claude/settings.local.json` (project-local, highest)
   It uses `env.ANTHROPIC_API_KEY` or `env.ANTHROPIC_AUTH_TOKEN`, and
   `env.ANTHROPIC_BASE_URL` when present (LLM gateway / enterprise proxy).
3. Set `ax.enabled` to `true` in VS Code settings (Settings → search "ax").
4. Run **`AX Score: Install Claude Code Hook`** to start capturing turns
   automatically. New Claude Code sessions will be scored on completion.

> Fallback: **AX Score: Set API Key** / **Set Anthropic Base URL** only apply
> when Claude settings have no credential. Claude settings always win, so a
> previously stored SecretStorage key will not override your Claude Code proxy.

> Cost note: every turn triggers one evaluator call using `ax.contextTurns`
> recent transcript messages. Lower that value (default 8) to reduce spend.

## Configuration

| Setting | Default | Description |
| --- | --- | --- |
| `ax.enabled` | `false` | Master switch for AX scoring. |
| `ax.evaluatorModel` | `claude-sonnet-4-5` | Model used for evaluation. The model id is recorded with every score, so model swaps are visible in trend data. |
| `ax.anthropicBaseUrl` | `https://api.anthropic.com` | Fallback Messages API endpoint when Claude settings do not set `ANTHROPIC_BASE_URL`. |
| `ax.contextTurns` | `8` | How many recent transcript messages to send per evaluation (cost/latency knob). |
| `ax.baselineMode` | `clean` | Baseline for diagnostic flags: `clean` (fixed 3s, paper default), `first-turn` (session's first evaluated prompt), or `manual`. |
| `ax.manualBaseline` | `3,3,3,3` | Per-dimension baselines for `manual` mode (clarity, actionability, fidelity, efficiency; 1–5 each). |
| `ax.claudeCode.enabled` | `false` | Enable the Claude Code adapter (hook + inbox). |
| `ax.cursor.enabled` | `false` | Enable the Cursor adapter (experimental: file-watch of Cursor's storage). |
| `ax.cursorStoragePath` | *(empty)* | Manual override for the Cursor transcript location (experimental). |
| `ax.showTokenCost` | `false` | Show per-turn token consumption next to the AX score. |

Commands:

- **AX Score: Open Panel** — open the sidebar and output channel.
- **AX Score: Evaluate Latest Turn** — re-score the newest turn (or re-flag it
  against the current baseline if the transcript is no longer in memory).
- **AX Score: Install Claude Code Hook** — wire up the Stop hook.
- **AX Score: Set API Key** — fallback key in SecretStorage (ignored when Claude settings already have a credential).
- **AX Score: Set Anthropic Base URL** — fallback evaluator endpoint (ignored when `ANTHROPIC_BASE_URL` is set in Claude settings).

## Development

Requires Node.js 20+ and VS Code 1.92+.

```sh
npm install          # install dev dependencies
npm test             # compile + run the node --test suites (no API key needed)
npm run watch        # tsc in watch mode, while F5 is running
npm run package      # vsce package → .vsix
```

To debug in VS Code: open the repository and press **F5** — a development
extension host launches with the `outFiles` and pre-compile task already wired
up (`.vscode/launch.json`).

### Project layout

```
bin/ax-score-hook.js      Claude Code Stop hook (plain JS, zero deps)
src/extension.ts          activation, serial eval queue, commands
src/config.ts             settings + SecretStorage key access
src/adapters/
  types.ts                agent-agnostic Turn / TurnEvent contracts
  claudeCode.ts           transcript (JSONL) parser
  claudeSettings.ts       reads ANTHROPIC_* from Claude Code settings.json
  inbox.ts                fs.watch inbox watcher (hook ↔ extension decoupling)
  installHook.ts          writes/backs up/removes the hook in ~/.claude/settings.json
src/evaluator/
  rubric.ts               CAFE system prompt + submit_scores tool (LOCKED SPEC)
  client.ts               evaluator call (Messages API, injectable base URL + fetch)
  flags.ts                deterministic flag math (paper formula)
src/store/
  sessionStore.ts         in-memory store + recordTurn (pure, testable)
  fileStore.ts            JSON-file StoreIO in globalStorage (debounced flush)
src/ui/                   status bar + sidebar webview
test/                     node --test suites (run against compiled out/)
```

### Architecture rules

- **Keep the core pure.** `flags.ts`, `rubric.ts`, `sessionStore.ts`, and the
  request-building parts of `client.ts` must not import `vscode` — that is
  what keeps them unit-testable in plain Node. Adapters own all agent-specific
  I/O.
- **The rubric is a locked spec.** Any change to `RUBRIC_SYSTEM_PROMPT` in
  `rubric.ts` must bump `RUBRIC_VERSION`; the composed prompt is snapshotted on
  first use so cross-version rubric edits are deliberate, not silent.
- **The hook must never block or crash** Claude Code's stop flow. It appends
  one line to the inbox and exits; failures are silent by design (the
  extension degrades to "no turn captured").
- **The inbox is the decoupling point.** The hook writes to
  `~/.ax-score/inbox` (stable across dev and packaged installs — deliberately
  *not* the extension's global storage, whose path changes between the two).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Open issues for bugs and ideas;
small, focused PRs are preferred.

## Credits & License

Attribution for the underlying research: [CREDITS.md](CREDITS.md).

License: [MIT](LICENSE)
