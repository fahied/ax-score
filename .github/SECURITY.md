# Security

AX Score reads Anthropic credentials from Claude Code settings files
(`~/.claude/settings.json` and workspace `.claude/settings*.json`) and may
store a fallback key in VS Code SecretStorage. Installing the hook writes
to `~/.claude/settings.json`. Those files are treated as trust boundaries.

## Threat model (by design)

- Evaluator credentials come from Claude Code's existing `env` block
  (`ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN`). A fallback key may live in
  VS Code's SecretStorage. Neither value is written by AX Score in plaintext
  and neither appears in logs.
- The inbox under `~/.ax-score/inbox` is local-only. The extension treats
  every inbox line as untrusted input: invalid or partially-written files are
  skipped, never crash the host.
- `installHook.ts` backs up `~/.claude/settings.json` before mutating it and
  dedupes by marker, so installs are idempotent and uninstalls surgical.

## Reporting a vulnerability

Do **not** open a public issue for a security problem. Email the maintainer
(linked in the repository's `package.json` / profile) or use GitHub's
**Private vulnerability reporting** (Settings → Security → Private
vulnerability reporting, enabled by default for new repositories).

- Expected response: acknowledgement within 7 days, fix or reasoned
  explanation within 30 days.
- Keep any reproduction steps private until a fix is released.
