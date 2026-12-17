import type { App } from 'octokit';
import type { AppDeps, PrJobContext } from '@/app/deps';
import { extractMention } from '@/chat/commands';
import { newlyCheckedActionIds } from '@/dashboard/actions';
import { DASHBOARD_MARKER } from '@/dashboard/render';
import { CHECK_NAME, REVIEW_AGAIN_ACTION } from '@/github/checks';
import { hasWriteAccess } from '@/github/permissions';
import { loadRepoConfig } from '@/github/repo-context';
import { type Octokit, type PrRef, prKey } from '@/github/types';
import { runDashboardActions } from '@/jobs/actions';
import { deleteMergedBranch, sweepRepository } from '@/jobs/branches';
import { analyzeCiFailures } from '@/jobs/ci';
import { autoMerge } from '@/jobs/merge';
import { handleMention } from '@/jobs/mention';
import { REVIEW_LABEL, type ReviewRequest, ensureReviewLabel, requestManualReview } from '@/jobs/request';
import { reviewPullRequest } from '@/jobs/review';

/** Wait for sibling workflows to finish before analyzing CI, so one analysis covers them all. */
const CI_DEBOUNCE_MS = 30_000;

/** Let a burst of check results settle before trying an automatic merge. */
const MERGE_DEBOUNCE_MS = 20_000;

/** Open pull requests reconsidered for an automatic merge after another one merges. */
const MAX_MERGE_FOLLOW_UPS = 30;

interface Sender {
  login: string;
  type?: string;
}

const isBot = (sender: Sender | null | undefined): boolean => !sender || sender.type === 'Bot' || sender.login.endsWith('[bot]');

async function pullRequestsForSha(octokit: Octokit, owner: string, repo: string, sha: string): Promise<number[]> {
  const pulls = await octokit.paginate(octokit.rest.pulls.list, { owner, repo, state: 'open', per_page: 100 });
  return pulls.filter((pull) => pull.head.sha === sha).map((pull) => pull.number);
}

export function registerHandlers(app: App, deps: AppDeps): void {
  const job = (octokit: Octokit, pr: PrRef): PrJobContext => ({ octokit, pr, deps });
  // Manual requests coalesce among themselves, never with automatic reviews (which may skip).
  // Automatic merges (`merge.auto`) are tried after anything that can make a pull request ready:
  // a review, a passing check, a removed label, another merge. Jobs of one pull request run in order,
  // so an attempt scheduled with a review runs after it.
  const scheduleMerge = (octokit: Octokit, pr: PrRef): void =>
    deps.queue.enqueueDebounced(prKey(pr), 'merge', MERGE_DEBOUNCE_MS, async () => {
      await autoMerge(job(octokit, pr));
    });
  const requestReview = (octokit: Octokit, pr: PrRef, request: ReviewRequest): void => {
    deps.queue.enqueue(prKey(pr), () => requestManualReview(job(octokit, pr), request), 'manual-review');
    scheduleMerge(octokit, pr);
  };

  app.webhooks.on(
    ['pull_request.opened', 'pull_request.reopened', 'pull_request.synchronize', 'pull_request.ready_for_review'],
    ({ octokit, payload }) => {
      const pr = { owner: payload.repository.owner.login, repo: payload.repository.name, number: payload.pull_request.number };
      deps.queue.enqueue(prKey(pr), () => reviewPullRequest(job(octokit, pr), 'auto'), 'review');
      scheduleMerge(octokit, pr);
    },
  );

  // Removing the hold label (or any other) may make a pull request ready to merge.
  app.webhooks.on('pull_request.unlabeled', ({ octokit, payload }) => {
    if (isBot(payload.sender)) return;
    scheduleMerge(octokit, { owner: payload.repository.owner.login, repo: payload.repository.name, number: payload.pull_request.number });
  });

  // After a merge, the other open pull requests may be ready too (stacked ones just got a new base).
  app.webhooks.on('pull_request.closed', async ({ octokit, payload }) => {
    if (!payload.pull_request.merged) return;
    const owner = payload.repository.owner.login;
    const repo = payload.repository.name;
    const defaultBranch = payload.repository.default_branch;
    const { config } = await loadRepoConfig(octokit, { owner, repo }, defaultBranch);

    // `cleanup.merged_branches`: delete the branch of a pull request merged by hand too (Lyzard's own
    // merges delete it already), then catch up on branches merged before, once a day at most.
    const head = payload.pull_request.head;
    if (config.cleanup.merged_branches && head.repo?.full_name === payload.repository.full_name) {
      const branch = { headRef: head.ref, headSha: head.sha, baseRef: payload.pull_request.base.ref };
      const log = deps.logger.child({ repo: `${owner}/${repo}`, job: 'branches' });
      deps.queue.enqueue(
        `${owner}/${repo}#branches`.toLowerCase(),
        async () => {
          const result = await deleteMergedBranch(octokit, { owner, repo }, defaultBranch, branch);
          log.info({ branch: branch.headRef, result }, 'merged branch cleanup');
          await sweepRepository(octokit, { owner, repo }, defaultBranch, log, config);
        },
        `delete:${branch.headRef}`,
      );
    }

    if (!config.merge.auto) return;
    const { data: pulls } = await octokit.rest.pulls.list({ owner, repo, state: 'open', per_page: MAX_MERGE_FOLLOW_UPS });
    for (const pull of pulls) scheduleMerge(octokit, { owner, repo, number: pull.number });
  });

  // The review label, added from the pull request's sidebar.
  app.webhooks.on('pull_request.labeled', ({ octokit, payload }) => {
    if (payload.label?.name !== REVIEW_LABEL.name || isBot(payload.sender)) return;
    const pr = { owner: payload.repository.owner.login, repo: payload.repository.name, number: payload.pull_request.number };
    requestReview(octokit, pr, { requestedBy: payload.sender.login, source: 'label' });
  });

  // "Review again" on the check run page, or its "Re-run" link. GitHub only sends these to the app
  // that created the check run.
  const reviewFromCheckRun = async (
    octokit: Octokit,
    owner: string,
    repo: string,
    run: { name: string; head_sha: string; pull_requests: Array<{ number: number }> },
    sender: Sender,
  ): Promise<void> => {
    if (run.name !== CHECK_NAME || isBot(sender)) return;
    let numbers = run.pull_requests.map((pull) => pull.number);
    if (numbers.length === 0) numbers = await pullRequestsForSha(octokit, owner, repo, run.head_sha);
    for (const number of numbers) requestReview(octokit, { owner, repo, number }, { requestedBy: sender.login, source: 'check-run' });
  };
  app.webhooks.on('check_run.requested_action', async ({ octokit, payload }) => {
    if (payload.requested_action?.identifier !== REVIEW_AGAIN_ACTION) return;
    await reviewFromCheckRun(octokit, payload.repository.owner.login, payload.repository.name, payload.check_run, payload.sender);
  });
  app.webhooks.on('check_run.rerequested', async ({ octokit, payload }) => {
    await reviewFromCheckRun(octokit, payload.repository.owner.login, payload.repository.name, payload.check_run, payload.sender);
  });

  // New installations and repositories get the review label right away.
  const labelRepositories = async (octokit: Octokit, repositories: Array<{ full_name: string }>): Promise<void> => {
    for (const repository of repositories) {
      const [owner, repo] = repository.full_name.split('/') as [string, string];
      await ensureReviewLabel(octokit, { owner, repo }).catch((error: unknown) =>
        deps.logger.warn({ err: error, repo: repository.full_name }, 'could not create the review label'),
      );
    }
  };
  app.webhooks.on('installation.created', async ({ octokit, payload }) => {
    await labelRepositories(octokit, payload.repositories ?? []);
  });
  app.webhooks.on('installation_repositories.added', async ({ octokit, payload }) => {
    await labelRepositories(octokit, payload.repositories_added);
  });

  app.webhooks.on('issue_comment.created', ({ octokit, payload }) => {
    if (!payload.issue.pull_request || isBot(payload.sender)) return;
    const request = extractMention(payload.comment.body, deps.mentionNames);
    if (request === null) return;
    const pr = { owner: payload.repository.owner.login, repo: payload.repository.name, number: payload.issue.number };
    deps.queue.enqueue(prKey(pr), () =>
      handleMention(job(octokit, pr), {
        kind: 'issue',
        commentId: payload.comment.id,
        author: payload.sender.login,
        request,
      }),
    );
  });

  app.webhooks.on('pull_request_review_comment.created', ({ octokit, payload }) => {
    if (isBot(payload.sender)) return;
    const request = extractMention(payload.comment.body, deps.mentionNames);
    if (request === null) return;
    const pr = { owner: payload.repository.owner.login, repo: payload.repository.name, number: payload.pull_request.number };
    deps.queue.enqueue(prKey(pr), () =>
      handleMention(job(octokit, pr), {
        kind: 'review',
        commentId: payload.comment.id,
        author: payload.sender.login,
        request,
        path: payload.comment.path,
        line: payload.comment.line ?? null,
        diffHunk: payload.comment.diff_hunk,
        inReplyTo: payload.comment.in_reply_to_id ?? null,
      }),
    );
  });

  // Ticking a checkbox edits Lyzard's dashboard comment.
  app.webhooks.on('issue_comment.edited', async ({ octokit, payload }) => {
    if (!payload.issue.pull_request || isBot(payload.sender)) return;
    if (payload.comment.user?.login !== deps.botLogin || !payload.comment.body.includes(DASHBOARD_MARKER)) return;
    const ids = newlyCheckedActionIds(payload.changes.body?.from ?? '', payload.comment.body);
    if (ids.length === 0) return;
    const pr = { owner: payload.repository.owner.login, repo: payload.repository.name, number: payload.issue.number };
    if (!(await hasWriteAccess(octokit, pr, payload.sender.login))) {
      deps.logger.warn({ pr: prKey(pr), sender: payload.sender.login }, 'checkbox ticked without write access');
      return;
    }
    const others = ids.filter((id) => id !== 'review');
    if (others.length > 0) deps.queue.enqueue(prKey(pr), () => runDashboardActions(job(octokit, pr), others, payload.sender.login));
    if (others.length < ids.length) requestReview(octokit, pr, { requestedBy: payload.sender.login, source: 'checkbox' });
  });

  app.webhooks.on('workflow_run.completed', async ({ octokit, payload }) => {
    const run = payload.workflow_run;
    const failed = ['failure', 'timed_out', 'startup_failure'].includes(run.conclusion ?? '');
    const passed = run.conclusion === 'success';
    if (!failed && !passed) return;
    const owner = payload.repository.owner.login;
    const repo = payload.repository.name;
    let numbers = (run.pull_requests ?? []).flatMap((pull) => (pull ? [pull.number] : []));
    if (numbers.length === 0) numbers = await pullRequestsForSha(octokit, owner, repo, run.head_sha);
    for (const number of numbers) {
      const pr = { owner, repo, number };
      if (passed) {
        scheduleMerge(octokit, pr);
        continue;
      }
      deps.queue.enqueueDebounced(prKey(pr), 'ci', CI_DEBOUNCE_MS, async () => {
        await analyzeCiFailures(job(octokit, pr), { force: false, applyFix: false });
      });
    }
  });

  // Other CI providers (CircleCI, Buildkite, Vercel…) report through check runs.
  app.webhooks.on('check_run.completed', async ({ octokit, payload }) => {
    const run = payload.check_run;
    const slug = run.app?.slug;
    // GitHub Actions results arrive as `workflow_run` above.
    if (slug === 'github-actions') return;
    const failed = ['failure', 'timed_out'].includes(run.conclusion ?? '') && slug !== deps.appSlug;
    const passed = run.conclusion === 'success';
    if (!failed && !passed) return;
    const owner = payload.repository.owner.login;
    const repo = payload.repository.name;
    let numbers = run.pull_requests.map((pull) => pull.number);
    if (numbers.length === 0) numbers = await pullRequestsForSha(octokit, owner, repo, run.head_sha);
    for (const number of numbers) {
      const pr = { owner, repo, number };
      if (passed) {
        scheduleMerge(octokit, pr);
        continue;
      }
      deps.queue.enqueueDebounced(prKey(pr), 'ci', CI_DEBOUNCE_MS, async () => {
        await analyzeCiFailures(job(octokit, pr), { force: false, applyFix: false });
      });
    }
  });

  app.webhooks.onError((error) => {
    deps.logger.error({ err: error }, 'webhook handler failed');
  });
}
