# Lyzard

Self-hosted GitHub App (TypeScript, Node 22+) that reviews pull requests and whole projects with Claude. See README.md
for features and setup.

## Layout

- `src/main.ts` — HTTP server, octokit `App`, webhook middleware.
- `src/app/` — dependency wiring (`deps.ts`) and webhook handlers (`handlers.ts`).
- `src/jobs/` — per-PR jobs: `review`, `ci`, `mention` (chat/commands), `actions` (dashboard checkboxes),
  `request` (manual review requests), `project` (whole-project review of a branch),
  `merge` (opt-in automatic merge once the review and checks are clean),
  `branches` (opt-in deletion of merged branches, on merge and in a daily sweep).
- `src/review/`, `src/ci/`, `src/chat/` — GitHub-independent engines: prompt building, Claude call,
  output normalization. Keep them pure so they stay testable.
- `src/project/` — whole-project reviews: file selection (`collect.ts`), engine (single pass or parts +
  synthesis), schema, and the report store on disk (`store.ts`).
- `src/web/` — the web app: GitHub sign-in (`github.ts`), encrypted sessions and CSRF (`session.ts`),
  routes (`server.ts`), server-rendered views (`views.ts`, escaping `html` template in `html.ts`), CSS
  and logo (`assets.ts`). No scripts in pages; the CSP forbids them.
- `src/dashboard/` — the single dashboard comment: render, signed state, checkbox actions, store.
- `src/github/` — thin Octokit helpers (files, commits via the Git Data API, checks, threads).
- `src/llm/` — Anthropic client (structured outputs + streaming + refusal fallback, model chosen per
  request), tiers and prices (`models.ts`), system prompts.
- `src/graph/` — the code graph, with no native dependencies: multi-language parser (`parse.ts`),
  graph with import resolution, PageRank, communities and repository map (`graph.ts`), focused excerpts
  of changed files (`excerpt.ts`), the symbol cache by blob SHA (`cache.ts`) and a tarball reader
  (`tar.ts`). `src/github/code-graph.ts` builds it from a commit.
- `src/review/incremental.ts` and `src/review/related.ts` — what a review re-sends after a push, and
  the code outside a pull request that uses what it changes.
- `src/routing/` — model routing: pure rules (`router.ts`), task signals (`signals.ts`), escalation runner
  (`model-router.ts`) and the per-repository memory of escalations (`memory.ts`).
- `src/ledger/` — the on-chain record of dashboard states: `StateLedger` interface, Stellar client,
  in-memory ledger for tests.
- `contracts/pr-state/` — the Soroban contract (Rust, soroban-sdk 23). `npm run contract:test`,
  `npm run contract:build`, then `npm run ledger:deploy` / `npm run ledger:check`.
- `src/i18n/messages.ts` — every user-facing string, in English and Spanish; `src/i18n/web.ts` for the web app.

## Rules

- Imports use `@/` (→ `src/`) and `@test/` (→ `test/`); relative imports fail lint.
- Everything technical is in English; Spanish only in `src/i18n`.
- Never force-push; only write to PR branches from the same repository and for users with write access.
- Configuration is read from the default branch, never from the pull request.
- Model text posted to GitHub goes through `sanitizeModelText`; on the web it goes through `markdown` /
  `inlineMarkdown` (escaped, credentials redacted). Never interpolate into HTML outside the `html` template.
- Untrusted text placed in a prompt goes through `defuseTags` (content) or `promptAttribute` (paths,
  names); undo them on what the model returns (`restoreTags`, `restoreAttribute`).
- Every state-changing web route is a POST that checks the session, the CSRF token and the origin.
- Never trust a dashboard state that did not pass `loadDashboard` (signature + on-chain digest), and
  record on the ledger before writing the comment (`saveDashboard`).
- Claude calls from jobs go through `deps.router.run`, never with a hard-coded model.
- Put what several requests share (rules, docs, a diff, the project tree) in the request's `context`,
  which is cached, and what changes per request (task, question, files of one part) in `prompt`. Never
  put anything that varies per request (a time, an id) into `context`.
- Nothing from a repository (code, review text, repo names) goes on chain: only digests and counters.
- Run `npm run check` (typecheck, lint, tests, build) before finishing a change.
