# Security

AX Score handles a secret you enter (the evaluator API key) and writes to
`~/.claude/settings.json` when installing the hook. Both are treated as
trust boundaries.

## Threat model (by design)

- The API key lives in VS Code's SecretStorage; it is never written to disk
  in plaintext and never appears in logs.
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
