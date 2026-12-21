# Contributing to AX Score

Thanks for your interest. This extension is intentionally small: one status
bar, one sidebar, one evaluator pipeline. Read the
[architecture section of the README](README.md#architecture-rules) before
opening a PR — the invariants matter more than the line count.

## Setup

```sh
git clone <repo-url>
cd ax-vscode
npm install        # Node.js 20+
npm test           # compile + unit tests (no API key required)
```

To develop the UI, open the repo in VS Code and press **F5** (the launch
config in `.vscode/launch.json` runs `tsc` and starts an extension host).
`npm run watch` in a second terminal keeps `out/` fresh as you edit.

The unit tests run against the compiled JavaScript in `out/`, so `npm test`
always compiles first. You do not need to run the extension to make
meaningful progress: the core (parser, flags, store, evaluator request
builder, rubric) is pure Node and fully covered by `test/*.test.mjs`.

## Conventions

- **TypeScript, strict.** Match the existing style: explicit return types on
  exported functions, JSDoc for non-obvious contracts, no `any` unless you
  are at a JSON boundary (and cast with a local type).
- **No `vscode` imports in pure modules.** `evaluator/`, `store/sessionStore.ts`,
  and the prompt/flag builders must stay importable from plain Node — the
  tests rely on it.
- **Rubric changes are versioned.** Bump `RUBRIC_VERSION` in
  `src/evaluator/rubric.ts` for any prompt change and say so in the PR
  description; the prompt is snapshotted per version on first use.
- **The hook is hot-path code.** `bin/ax-score-hook.js` runs inside Claude
  Code's stop flow: keep it dependency-free, keep it synchronous, and never
  let it throw or delay.
- **Privacy by construction.** Nothing in this repo should ever contain
  real API keys, transcripts, usernames, or personal paths. Tests use the
  synthetic fixture in `test/fixtures/` — extend that style, don't paste real
  session data.

## Testing

```sh
npm test                       # everything
node --test test/flags.test.mjs   # a single suite (out/ must be compiled)
```

When adding a feature, add a failing test first. Evaluator behavior is tested
with an injected `fetchImpl` (`EvaluateOptions.fetchImpl`) — use that
pattern; never call a real API from tests.

## Pull requests

1. Branch off `main` (or `master` — follow the repo's default branch).
2. Keep PRs small and focused; one concern per PR.
3. `npm test` must pass. UI changes should be sanity-checked under F5.
4. Update the README configuration table when you add or rename a setting.
5. Fill in the PR template.

## Releasing (maintainers)

Release flow is automated: a pushed tag `v*` triggers `.github/workflows/release.yml`,
which lints, tests, packages with `vsce`, and publishes a GitHub Release with
the `.vsix` attached (tag derived from the version in `package.json`).

```sh
# 1. bump the version in package.json + package-lock.json (npm version patch|minor)
# 2. tag and push — the pipeline does the rest
git tag v$(node -p 'require("./package.json").version')
git push origin main --tags
```

For a manual run without a tag: Actions → Release → Run workflow.

## Things to avoid

- Adding runtime dependencies. The only runtime code outside the extension
  host is `bin/ax-score-hook.js`, which must stay zero-dependency.
- Hardcoding user paths, emails, or keys anywhere (tests, fixtures, docs).
- Changing `~/.claude/settings.json` handling without preserving the backup
  + dedupe behavior in `src/adapters/installHook.ts` (it is idempotent on
  purpose; old installs self-heal).
