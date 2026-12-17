# Lyzard

Self-hosted GitHub App (TypeScript, Node 22+) that reviews pull requests with Claude. See README.md
for features and setup.

## Layout

- `src/main.ts` — HTTP server, octokit `App`, webhook middleware.
- `src/app/` — dependency wiring (`deps.ts`) and webhook handlers (`handlers.ts`).
- `src/jobs/` — per-PR jobs: `review`, `ci`, `mention` (chat/commands), `actions` (dashboard checkboxes),
  `merge` (opt-in automatic merge once the review and checks are clean).
- `src/review/`, `src/ci/`, `src/chat/` — GitHub-independent engines: prompt building, Claude call,
  output normalization. Keep them pure so they stay testable.
- `src/dashboard/` — the single dashboard comment: render, signed state, checkbox actions, store.
- `src/github/` — thin Octokit helpers (files, commits via the Git Data API, checks, threads).
- `src/llm/` — Anthropic client (structured outputs + streaming + refusal fallback, model chosen per
  request), tiers and prices (`models.ts`), system prompts.
- `src/routing/` — model routing: pure rules (`router.ts`), task signals (`signals.ts`), escalation runner
  (`model-router.ts`) and the per-repository memory of escalations (`memory.ts`).
- `src/ledger/` — the on-chain record of dashboard states: `StateLedger` interface, Stellar client,
  in-memory ledger for tests.
- `contracts/pr-state/` — the Soroban contract (Rust, soroban-sdk 23). `npm run contract:test`,
  `npm run contract:build`, then `npm run ledger:deploy` / `npm run ledger:check`.
- `src/i18n/messages.ts` — every user-facing string, in English and Spanish.

## Rules

- Imports use `@/` (→ `src/`) and `@test/` (→ `test/`); relative imports fail lint.
- Everything technical is in English; Spanish only in `src/i18n`.
- Never force-push; only write to PR branches from the same repository and for users with write access.
- Configuration is read from the default branch, never from the pull request.
- Model text posted to GitHub goes through `sanitizeModelText`.
- Never trust a dashboard state that did not pass `loadDashboard` (signature + on-chain digest), and
  record on the ledger before writing the comment (`saveDashboard`).
- Claude calls from jobs go through `deps.router.run`, never with a hard-coded model.
- Nothing from a repository (code, review text, repo names) goes on chain: only digests and counters.
- Run `npm run check` (typecheck, lint, tests, build) before finishing a change.
