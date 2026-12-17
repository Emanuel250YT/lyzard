# 🦎 Lyzard

Lyzard is a self-hosted GitHub App that reviews pull requests with Claude. It keeps everything in one
dashboard comment per pull request, explains failing CI, and pushes fixes when someone ticks a
checkbox or asks for a change.

## What it does

| Feature | How it works |
|---|---|
| **Code review** | On every opened or updated PR, Claude reads the annotated diff, the full new version of the changed files and your repository rules, and reports only actionable problems, ranked by severity. |
| **One living dashboard** | A single comment with collapsible sections: CI failure analysis, code review, checks & automations, tips. It is edited in place and moved down after a push when it got buried. |
| **Few inline comments** | Only findings at or above `inline_min_severity` (default `major`) get an inline comment, with a GitHub suggestion block when there is a fix. Fixed issues get their threads resolved. |
| **One-click fixes** | Each finding with a fix has an "Apply this fix" checkbox (plus "apply all"). Ticking it commits the fix to the PR branch, never force-pushing. |
| **CI failure analysis** | When GitHub Actions (or another CI reporting check runs) fails, Lyzard reads the logs, groups failures with the same root cause, classifies them as code / flaky / infrastructure, and offers a fix or a re-run. Optional autofix with an attempt limit. |
| **Chat** | Mention `@lyzard` in a PR comment or an inline thread to ask a question or request a change (`@lyzard rename this to fetchUser`). Change requests are pushed as a commit. |
| **PR summary** | Adds a summary and a per-file walkthrough to the PR description, inside markers, without touching the author's text. |
| **Merge gate** | A `Lyzard` check run fails when there are findings in `block_on` (default `critical`). Make it a required check to block merges. |
| **Auto-merge** | Opt in with `merge.auto`: Lyzard waits until the changes it asked for are made (pushed, or applied with its "Apply this fix" checkboxes), and once its review of the head commit has no open findings in `merge.hold_on` (default: every severity) and every check passed, it merges the PR and deletes its branch. Stacked PRs move to the merged PR's base first. |
| **Merged branch cleanup** | Opt in with `cleanup.merged_branches`: when a PR is merged, by Lyzard or by hand, Lyzard deletes its branch (moving PRs stacked on it to its base first), and once a day it deletes branches merged earlier. It never deletes the default branch, a protected branch, a branch with commits after the merge, or one another open PR comes from. |
| **Custom checks and rules** | Natural-language checks in `.lyzard.yml`, review rules in `.lyzard/rules/*.md`, plus `CLAUDE.md` / `AGENTS.md` / `CONTRIBUTING.md` as context. |
| **Automatic model choice** | Each task goes to the cheapest model that fits it: Haiku for docs-only changes and quick questions, Sonnet for regular changes, Opus for large or security-sensitive ones. Results that fail a check are retried on a stronger model, and Lyzard learns per repository when the cheaper model is not enough. |
| **Tamper-proof state on Stellar** | The digest of every dashboard state is recorded in a Soroban contract that only the bot can write. An edited, replayed or copied dashboard is discarded instead of being trusted. |
| **Whole-project review** | From the web app, review an entire branch, not only a diff: Lyzard reads the most important files within a budget (big repositories in parts, merged by a final pass) and writes a report on security, bugs, architecture and maintenance, with every finding linked to its lines. The report's digest is recorded on Stellar too. |
| **Web app** | Sign in with GitHub to see the repositories where Lyzard is installed, start a project review, read its reports, and ask for a review of any open pull request. |

Commands: `@lyzard review`, `@lyzard fix ci`, `@lyzard pause`, `@lyzard resume`, `@lyzard help`, or any
question or request in plain language. The label `lyzard-skip` skips a PR.

To ask for a review from GitHub's web UI without typing a command (any collaborator with write access):

- add the **`lyzard-review`** label from the PR sidebar. Lyzard creates it in every repository it is
  installed on, removes it when it starts, and it works on PRs Lyzard has never reviewed;
- tick **🔁 Review this pull request again** at the bottom of the dashboard;
- press **Review again** (or **Re-run**) on the `Lyzard` check in the Checks tab.

GitHub does not let apps be picked in the Reviewers box, so these are the web equivalents. Lyzard's
own web app (below) has a **Review** button next to every open pull request as well.

### Web app

With `LYZARD_PUBLIC_URL` and `GITHUB_CLIENT_SECRET` set, the server also hosts a small web app at its
public address. People sign in with GitHub (the app's own OAuth flow, no extra OAuth app) and see only
repositories where Lyzard is installed and they already have access; starting a review needs write
access. From a repository page they can:

- **review the whole project** on any branch and read the report: overall risk, what to do first,
  findings grouped by severity with links to the exact lines, architecture notes, strengths, coverage,
  cost, and whether the report still matches its record on Stellar;
- **review an open pull request**, which runs the same review as the `lyzard-review` label.

Reports are kept on disk (`LYZARD_DATA_DIR/projects`, the last 30 per repository). Pages are
server-rendered HTML with no scripts; sessions are encrypted cookies, forms carry CSRF tokens.

## Setup

You need Node.js 22.12+, a Claude API key and a server reachable over HTTPS.

1. **Install and configure**

   ```bash
   npm install
   cp .env.example .env   # then set ANTHROPIC_API_KEY
   ```

2. **Deploy the state contract on Stellar.** Needs the [Stellar CLI](https://developers.stellar.org/docs/tools/cli)
   and Rust with the `wasm32v1-none` target. On testnet the accounts are funded by friendbot:

   ```bash
   npm run contract:build
   npm run ledger:deploy      # writes STELLAR_CONTRACT_ID and STELLAR_WRITER_SECRET into .env
   npm run ledger:check       # writes, reads back, and checks a foreign account is rejected
   ```

   For mainnet: `STELLAR_DEPLOYER_SECRET=S… STELLAR_RPC_URL=https://… npm run ledger:deploy -- --network mainnet --admin G…`
   (the admin is an account you keep offline; it can rotate the writer and upgrade the contract).

   To deploy, administer and write from one wallet you already have: `STELLAR_DEPLOYER_SECRET=S… npm run ledger:deploy -- --writer deployer`
   (its secret then goes to `.env` as `STELLAR_WRITER_SECRET` and pays every record's fee).
   Add `--save-to .env.mainnet` to keep a deployment's settings out of `.env`, so Lyzard stays on its current ledger.

3. **Create the GitHub App.** This opens a local page that registers the app through GitHub's manifest
   flow and writes `GITHUB_APP_ID`, `GITHUB_PRIVATE_KEY` and `GITHUB_WEBHOOK_SECRET` into `.env`:

   ```bash
   npm run setup -- --webhook-url https://lyzard.example.com/api/github/webhooks
   # for an organization: add --org my-org; for another name: --name "Lyzard Review"
   ```

   GitHub app names are global: if "Lyzard" is taken, pick another name. Mentions use the app's slug
   (`@your-slug`), and `@lyzard` always works too.

4. **Deploy** (Docker):

   ```bash
   docker compose up -d --build
   curl http://127.0.0.1:3710/healthz
   ```

   Put a reverse proxy with TLS in front of port 3710 (see `deploy/nginx.conf.example`). Without Docker:
   `npm run build && npm start`.

   To deploy from your machine to a server with Docker over SSH (files ignored by git are never sent;
   `--env` uploads your local `.env` once, later deploys keep the server's copy):

   ```bash
   SSH_KEY=~/.ssh/my_server_key scripts/deploy-vps.sh ubuntu@my-server --env
   ```

5. **Install the app** on the repositories you want reviewed (the setup script prints the link).

6. Optionally add a `.lyzard.yml` to the default branch (see `.lyzard.example.yml`).

7. **Turn on the web app** (optional). In the GitHub App settings, set the **Callback URL** to
   `https://lyzard.example.com/auth/callback` and generate a **client secret**, then add to `.env`:

   ```bash
   LYZARD_PUBLIC_URL=https://lyzard.example.com
   GITHUB_CLIENT_SECRET=…
   ```

   Your reverse proxy must forward every path to Lyzard, not only `/api/github/webhooks`.

### Try the reviewer without GitHub

```bash
npm run review:local -- --repo ../some-project              # uncommitted changes vs HEAD
npm run review:local -- --repo ../some-project --base main --lang es
```

## Configuration

Server settings live in `.env` (see `.env.example`):

| Variable | Default | Purpose |
|---|---|---|
| `ANTHROPIC_API_KEY` | — | Claude API key. |
| `LYZARD_MODEL` | `auto` | `auto` routes each task to a tier; a model id (e.g. `claude-opus-5-5`) pins every task to it. |
| `LYZARD_MODEL_FAST` / `_BALANCED` / `_DEEP` | Haiku 5.5 / Sonnet 5.5 / Opus 5.5 | Model behind each tier. |
| `LYZARD_DAILY_BUDGET_USD` | `0` (unlimited) | Estimated spend per UTC day across all repositories. From 80% on, tasks step down one tier; at 100% Lyzard pauses until midnight UTC. |
| `LYZARD_CONCURRENCY` | `3` | PRs processed at the same time (jobs on one PR always run one at a time). |
| `LYZARD_DATA_DIR` | `data` | Where the routing memory (`routing.json`) is kept. Mount it as a volume. |
| `GITHUB_APP_ID`, `GITHUB_PRIVATE_KEY` (or `GITHUB_PRIVATE_KEY_PATH`), `GITHUB_WEBHOOK_SECRET` | — | Written by `npm run setup`. |
| `LYZARD_STATE_SECRET` | webhook secret | Signs the dashboard state and derives its on-chain key. Changing it starts every PR over. |
| `LYZARD_LEDGER` | `stellar` | `none` runs without the contract (signature only, no replay protection). |
| `STELLAR_NETWORK`, `STELLAR_RPC_URL`, `STELLAR_CONTRACT_ID`, `STELLAR_WRITER_SECRET` | testnet | Written by `npm run ledger:deploy`. Mainnet needs `STELLAR_RPC_URL`. |
| `PORT` | `3710` | HTTP port. Webhooks arrive at `/api/github/webhooks`, health at `/healthz`. |
| `LYZARD_PUBLIC_URL` | — | Public HTTPS address of the server. With `GITHUB_CLIENT_SECRET`, turns on the web app. |
| `GITHUB_CLIENT_SECRET` | — | Client secret of the GitHub App, for "Sign in with GitHub". |
| `LYZARD_WEB_SECRET` | state secret | Encrypts web sessions and signs CSRF tokens. Changing it signs everyone out. |

Per-repository settings live in `.lyzard.yml` on the default branch; `.lyzard.example.yml` documents
every key. Lyzard never reads its configuration from the pull request itself.

## How it works

- **State on GitHub, anchored on Stellar.** All per-PR state (findings, fixes, CI analysis, action
  progress) lives in the dashboard comment as a compressed, HMAC-signed blob. Before every save, the
  SHA-256 of that blob is recorded in the PR-state contract (`contracts/pr-state`), under a key that is
  an HMAC of the repository and PR number, together with a sequence number, the head commit, the verdict
  and the number of open findings. On load, Lyzard only trusts the blob whose digest is the latest one
  on chain. No code or review text goes on chain: the ledger proves integrity without exposing private
  repositories. There is no database; restarts lose only queued jobs.
- **Model routing.** Before each Claude call the router looks at the task (review, CI, chat), the size
  of the change, whether it touches docs only or sensitive code (auth, crypto, payments, migrations, CI
  workflows, contracts…) and whether the result will be pushed, and picks a tier and an effort level.
  A result that comes back malformed, cut off, refused, or that fails a task check (review findings
  pointing outside the diff, CI or chat edits that do not apply) is retried one tier up. Escalations are
  remembered per repository and task: three within the last ten runs make that repository start one tier
  higher for 14 days. The dashboard footer shows why the tier was picked, the input and output tokens and the estimated cost (never the model name),
  plus the Stellar transaction that recorded the state and the contract's address, linked to the explorer.
- **Job queue.** Webhooks are answered immediately and work runs in an in-process queue: one PR at a
  time per PR, several PRs in parallel, and a burst of pushes collapses into one review of the latest
  commit. CI analysis waits 30 seconds so sibling workflows are analyzed together.
- **Claude calls** use structured outputs (validated with zod), streaming, prompt caching, and the
  server-side refusal fallback on models that support it. What a request shares with the next one leads
  the prompt behind a cache breakpoint: repository rules and docs for reviews, the pull request and its
  diff for chat and CI, the tree and repository map for every part of a project review.
- **Code graph.** `src/graph` parses source files without native dependencies (TypeScript/JavaScript,
  Python, Go, Rust, Java/Kotlin/Scala, C#, Ruby, PHP, C/C++): definitions with their line ranges,
  imports and the identifiers each file uses. Imports are resolved per language (tsconfig `paths`,
  `go.mod`, `crate::`, relative modules) and shared identifiers add weaker edges, like Aider's
  repository map; PageRank ranks the files and label propagation groups them. Parsed files are cached
  on disk by git blob SHA (`LYZARD_DATA_DIR/graph`), so a review only downloads and parses the files
  that changed; a repository seen for the first time comes in one tarball.
- **What a review reads.** Diffs first, with new-file line numbers. Then, for each changed file, the
  new version: whole when it is short, otherwise the changed code with the whole function or class
  around it, the imports, and an outline (signature and line) of everything else; files the diff already
  shows whole are not repeated. Then the code outside the pull request that uses a definition it
  changed (the blast radius, from the graph), with the lines that use it. After a push, an automatic
  review sends only the files changed since the last review (a compare of the two commits) and keeps
  the findings of the others; a push that changes no file of the pull request, like merging the base
  branch, keeps the review without calling Claude. A force-push, a manual request or a failed review
  reads everything again.
- **Line accuracy.** Diffs are sent with new-file line numbers on every line; findings outside the diff
  are dropped, fixes carry the original lines and are re-located if the code moved before they are
  applied.
- **Whole-project reviews.** Lyzard reads the branch's tree, drops generated, vendored, binary and
  credential files (`.env`, keys, certificates), and ranks the rest: manifests, the README, entry points
  and sensitive code first, tests and docs last; within a group, the files the code graph ranks
  central come first. It reads as many as fit `project.max_context_chars`.
  Up to about 350K characters go in one request; bigger projects are read in parts on the balanced tier
  (the deep tier for sensitive parts) and merged by a final request on the deep tier. Parts keep files
  that depend on each other together, and every part sees the same tree and map of the most central
  files, read from the cache after the first part. Findings must point at real lines of files Lyzard
  read; the rest are dropped.

## Security

- Webhook signatures are verified. The dashboard state is signed and its digest is recorded on Stellar,
  so editing the comment, pasting back an older state, or copying a state from another PR cannot make
  Lyzard apply a fix it did not propose for that PR and commit. Only the writer account can record, and
  Lyzard refuses to start if its key is not the contract's writer.
- Pushing code (checkboxes, chat edits, CI fixes) requires a collaborator with write access, and never
  happens on pull requests from forks.
- Auto-merge is off unless the default branch's `.lyzard.yml` turns it on. It only merges pull requests
  from the same repository whose author has write access, never drafts or PRs labeled `lyzard-hold`, and
  passes the reviewed commit to GitHub so a later push makes the merge fail instead of landing unreviewed
  code. A PR that changes `.github/workflows/` needs the app's `Workflows: write` permission to merge.
- By default only collaborators with write access can talk to Lyzard (`chat.allow`), which protects
  your Claude budget on public repositories.
- PR content and repository files are treated as untrusted data in every prompt: Lyzard's own prompt
  tags are defused inside them and paths are escaped, so code cannot close its block and pose as
  instructions. Model output is sanitized before posting (no hidden markers, no accidental @mentions,
  credentials redacted), and fixes whose code looks like a credential are never offered.
- Whole-project reviews never send credential files to Claude, and report pages render model text from
  escaped Markdown under a strict Content Security Policy.

## Costs

Each review is one Claude request (two when it escalates). Docs-only PRs and short questions run on
Haiku and cost a fraction of a cent; regular PRs run on Sonnet; only large or sensitive ones run on
Opus. The footer of every dashboard shows the estimated cost and the input and output tokens. Cap it
with `routing.max_tier`, `LYZARD_DAILY_BUDGET_USD`, `max_context_chars` or `ignore_paths`.

Most of a review's cost is input: the code Claude reads. Measured on this repository's own pull
requests, excerpts cut a first review's context by a third to a half, and incremental reviews cut the
follow-up pushes of a long pull request by about 85% (nine pushes on a 32-file PR: from about 650K to
90K input tokens). Prompt caching bills repeated context at a tenth of the input price (a twentieth on
Sonnet and Opus 5.5).

A whole-project review costs more: a small project is one Sonnet request (well under a dollar), and a
project read in parts costs one request per part plus an Opus request to merge them. The report shows
its cost. `project.max_context_chars` caps how much is read.

On Stellar, the first state of a PR pays the rent for its record (about 0.32 XLM on testnet, for 120
days); every later state costs about 0.0005 XLM. The writer account pays these fees.

## Development

```bash
npm run dev        # watch mode (needs the GitHub variables in .env)
npm run check      # typecheck, lint, tests and build
npm run contract:test   # the Soroban contract's unit tests
```

Imports use the `@/` alias for `src/` (and `@test/` for `test/`); relative imports are rejected by the
linter.
