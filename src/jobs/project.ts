import type { AppDeps } from '@/app/deps';
import { routePreferences } from '@/config/repo-config';
import { looksBinary } from '@/github/files';
import { loadRepoContext } from '@/github/repo-context';
import { type Octokit, isStatus } from '@/github/types';
import { describeLlmError } from '@/llm/client';
import { type ProjectFile, type TreeEntry, selectProjectFiles } from '@/project/collect';
import { type ProjectCall, runProjectReview } from '@/project/engine';
import { type ProjectReport, type ProjectStore, reportLedgerEntry, reportLedgerKey } from '@/project/store';
import { createSensitivityCheck } from '@/routing/signals';

const FETCH_CONCURRENCY = 8;

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await fn(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function failureMessage(error: unknown): string {
  if (isStatus(error, 404)) return 'GitHub could not find the branch or the repository (was it renamed or deleted?)';
  if (isStatus(error, 403)) return 'GitHub refused access to the repository';
  if (error instanceof Error && error.name === 'ProjectEmptyError') return error.message;
  return describeLlmError(error);
}

/**
 * Reviews a whole repository at the head of a branch and stores the report: reads the tree, picks
 * the most important files within the budget, runs the project engine through the model router and
 * records the report's digest on the ledger.
 */
export async function runProjectJob(octokit: Octokit, deps: AppDeps, store: ProjectStore, report: ProjectReport): Promise<void> {
  const repo = { owner: report.owner, repo: report.repo };
  const log = deps.logger.child({ repo: `${report.owner}/${report.repo}`, job: 'project', report: report.id });
  const update = (changes: Partial<ProjectReport>): void => {
    Object.assign(report, changes);
    store.save(report);
  };

  try {
    update({ status: 'running', progress: { step: 'collecting', part: 0, parts: 0 } });
    const { data: info } = await octokit.rest.repos.get(repo);
    const { data: branch } = await octokit.rest.repos.getBranch({ ...repo, branch: report.branch });
    const sha = branch.commit.sha;
    update({ sha });

    // Configuration and guidelines come from the default branch, like for pull requests.
    const context = await loadRepoContext(octokit, repo, info.default_branch);
    const { data: tree } = await octokit.rest.git.getTree({ ...repo, tree_sha: sha, recursive: 'true' });
    if (tree.truncated) log.warn('the repository tree is too large; GitHub returned part of it');
    const entries: TreeEntry[] = tree.tree.flatMap((entry) =>
      entry.type === 'blob' && entry.path && entry.sha ? [{ path: entry.path, sha: entry.sha, size: entry.size ?? 0 }] : [],
    );
    const selection = selectProjectFiles(entries, context.config, context.config.project.max_context_chars);
    const fetched = await mapLimit(selection.selected, FETCH_CONCURRENCY, async (entry): Promise<ProjectFile | null> => {
      const { data } = await octokit.rest.git.getBlob({ ...repo, file_sha: entry.sha });
      const content = Buffer.from(data.content, data.encoding === 'base64' ? 'base64' : 'utf8').toString('utf8');
      return looksBinary(content) ? null : { path: entry.path, content };
    });
    const files = fetched.filter((file): file is ProjectFile => file !== null);
    if (files.length === 0) {
      const error = new Error('There is no source code to review on this branch.');
      error.name = 'ProjectEmptyError';
      throw error;
    }
    update({
      coverage: {
        filesRead: files.length,
        filesTotal: selection.candidates.length,
        charsRead: files.reduce((total, file) => total + file.content.length, 0),
        charsTotal: selection.candidateChars,
      },
    });

    const scope = `${report.owner}/${report.repo}`.toLowerCase();
    const preferences = routePreferences(context.config, 'project');
    const call: ProjectCall = (signals, attempt, usageOf, check) =>
      deps.router.run(scope, signals, preferences, { attempt, usageOf, ...(check ? { check } : {}) });
    const run = await runProjectReview(
      deps.llm,
      call,
      {
        repository: `${report.owner}/${report.repo}`,
        branch: report.branch,
        sha,
        tree: selection.candidates.map((entry) => entry.path),
        files,
        rules: context.rules,
        docs: context.docs,
        language: report.language,
        isSensitive: createSensitivityCheck(context.config.routing.sensitive_paths),
      },
      (progress) => update({ progress: { step: progress.stage, part: progress.part, parts: progress.parts } }),
    );
    update({ result: run.result, usage: run.usage, progress: { step: 'recording', part: run.parts, parts: run.parts } });

    if (deps.ledger) {
      try {
        const receipt = await deps.ledger.write(reportLedgerKey(report, deps.stateSecret), reportLedgerEntry(report));
        report.anchor = {
          network: deps.ledger.network,
          seq: receipt.seq,
          txUrl: receipt.txHash ? deps.ledger.txUrl(receipt.txHash) : null,
        };
      } catch (error) {
        log.warn({ err: error }, 'could not record the report on the ledger');
      }
    }
    update({ status: 'done', progress: null, finishedAt: new Date().toISOString() });
    log.info({ findings: run.result.findings.length, parts: run.parts, costUsd: run.usage.costUsd }, 'project review done');
  } catch (error) {
    log.error({ err: error }, 'project review failed');
    update({ status: 'failed', progress: null, error: failureMessage(error), finishedAt: new Date().toISOString() });
  }
}
