import { beforeEach, describe, expect, it } from 'vitest';
import { type PrJobContext, dashboardContext } from '@/app/deps';
import { encodeState, extractState, extractStateToken, stateMarker } from '@/dashboard/state';
import { loadDashboard } from '@/dashboard/store';
import { MemoryStateLedger } from '@/ledger/memory';
import { ledgerEntryFor, ledgerKey, stateDigest } from '@/ledger/types';
import { runDashboardActions } from '@/jobs/actions';
import { handleMention } from '@/jobs/mention';
import { REVIEW_LABEL, ensureReviewLabel, requestManualReview } from '@/jobs/request';
import { reviewPullRequest } from '@/jobs/review';
import { FakeGitHub, base64, fakeLlm, testDeps } from '@test/helpers';

const HEAD = 'c'.repeat(40);
const NEW_COMMIT = 'd'.repeat(40);
const CONTENT = ['export async function getUser(id: string) {', '  const user = await db.find(id);', '  return user.name;', '}', ''].join('\n');
const PATCH = ['@@ -1,3 +1,4 @@', ' export async function getUser(id: string) {', '-  return db.find(id);', '+  const user = await db.find(id);', '+  return user.name;', ' }'].join('\n');

const REVIEW_OUTPUT = {
  summary: 'getUser now returns the name.',
  walkthrough: [{ path: 'src/user.ts', change: 'Returns the user name.' }],
  findings: [
    {
      previous_id: null,
      path: 'src/user.ts',
      start_line: 3,
      end_line: 3,
      severity: 'critical',
      category: 'bug',
      title: 'Missing users crash getUser',
      explanation: '`db.find` returns null for unknown ids.',
      fix: { replacement: '  return user?.name ?? null;', description: 'Return null for unknown users.' },
    },
  ],
  resolved_previous_ids: [],
  checks: [],
};

interface Comment {
  id: number;
  body: string;
  user: { login: string };
}

function setup() {
  const pr = {
    number: 1,
    title: 'Return user names',
    body: 'Author text',
    draft: false,
    state: 'open',
    labels: [],
    user: { login: 'dev' },
    base: { ref: 'main', sha: 'b'.repeat(40), repo: { full_name: 'acme/app', default_branch: 'main' } },
    head: { ref: 'feature', sha: HEAD, repo: { full_name: 'acme/app' } },
    html_url: 'https://github.com/acme/app/pull/1',
  };
  const comments: Comment[] = [];
  let reviewComments: Array<{ id: number; body: string }> = [];
  const trees: unknown[] = [];

  const gh = new FakeGitHub()
    .on('GET /repos/acme/app/pulls/1', () => pr)
    .on('PATCH /repos/acme/app/pulls/1', (request) => {
      pr.body = (request.body as { body: string }).body;
      return pr;
    })
    .on('GET /repos/acme/app/pulls/1/files', () => [
      { filename: 'src/user.ts', status: 'modified', additions: 2, deletions: 1, patch: PATCH },
    ])
    .on('GET /repos/acme/app/contents/src/user.ts', (_request, url) =>
      url.searchParams.get('ref') === HEAD ? { type: 'file', encoding: 'base64', content: base64(CONTENT), path: 'src/user.ts' } : undefined,
    )
    .on('GET /repos/acme/app/issues/1/comments', () => comments)
    .on('POST /repos/acme/app/issues/1/comments', (request) => {
      const comment = { id: 100 + comments.length, body: (request.body as { body: string }).body, user: { login: 'lyzard[bot]' } };
      comments.push(comment);
      return comment;
    })
    .on('PATCH /repos/acme/app/issues/comments/:id', (request) => {
      const comment = comments.find((candidate) => candidate.id === Number(request.path.split('/').pop()));
      if (comment) comment.body = (request.body as { body: string }).body;
      return comment;
    })
    .on('POST /repos/acme/app/check-runs', () => ({ id: 7 }))
    .on('PATCH /repos/acme/app/check-runs/7', () => ({ id: 7 }))
    .on('POST /repos/acme/app/pulls/1/reviews', (request) => {
      reviewComments = (request.body as { comments: Array<{ body: string }> }).comments.map((comment, index) => ({ id: 900 + index, body: comment.body }));
      return { id: 55 };
    })
    .on('GET /repos/acme/app/pulls/1/reviews/55/comments', () => reviewComments)
    .on('GET /repos/acme/app/collaborators/:user/permission', (request) =>
      request.path.includes('/dev/') ? { permission: 'write', role_name: 'write' } : { permission: 'read', role_name: 'read' },
    )
    .on('POST /repos/acme/app/issues/comments/:id/reactions', () => ({ id: 1 }))
    .on('GET /repos/acme/app/git/ref/heads/feature', () => ({ object: { sha: HEAD } }))
    .on(`GET /repos/acme/app/git/commits/${HEAD}`, () => ({ sha: HEAD, tree: { sha: 'tree1' } }))
    .on('GET /repos/acme/app/git/trees/tree1', () => ({ tree: [{ path: 'src', type: 'tree', sha: 'tree2', mode: '040000' }] }))
    .on('GET /repos/acme/app/git/trees/tree2', () => ({ tree: [{ path: 'user.ts', type: 'blob', sha: 'blob1', mode: '100644' }] }))
    .on('POST /repos/acme/app/git/trees', (request) => {
      trees.push(request.body);
      return { sha: 'tree3' };
    })
    .on('POST /repos/acme/app/git/commits', () => ({ sha: NEW_COMMIT, html_url: `https://github.com/acme/app/commit/${NEW_COMMIT}` }))
    .on('PATCH /repos/acme/app/git/refs/heads/feature', () => ({ object: { sha: NEW_COMMIT } }));

  return { gh, pr, comments, trees };
}

describe('review job', () => {
  let env: ReturnType<typeof setup>;
  let context: PrJobContext;
  let llm: ReturnType<typeof fakeLlm>;

  beforeEach(() => {
    env = setup();
    llm = fakeLlm({
      review: REVIEW_OUTPUT,
      chat: {
        reply: 'Renamed `getUser` to `fetchUser`.',
        edits: [{ path: 'src/user.ts', find: 'export async function getUser(', replace: 'export async function fetchUser(' }],
        commit_message: 'Rename getUser to fetchUser',
      },
    });
    context = { octokit: env.gh.octokit(), pr: { owner: 'acme', repo: 'app', number: 1 }, deps: testDeps(llm) };
  });

  it('posts the dashboard, an inline comment, the summary and a failing check run', async () => {
    await reviewPullRequest(context, 'auto');

    expect(env.comments).toHaveLength(1);
    const dashboard = env.comments[0]!.body;
    expect(dashboard).toContain('Missing users crash getUser');
    expect(dashboard).toContain('🔴 Changes requested');
    const state = extractState(dashboard, 'test-secret');
    expect(state?.review?.findings[0]).toMatchObject({ inlineCommentId: 900, status: 'open' });
    expect(state?.reviewingSha).toBeNull();

    const [review] = env.gh.sent('POST', '/pulls/1/reviews');
    const inline = (review!.body as { comments: Array<{ line: number; body: string }> }).comments;
    expect(inline).toHaveLength(1);
    expect(inline[0]!.line).toBe(3);
    expect(inline[0]!.body).toContain('```suggestion\n  return user?.name ?? null;\n```');

    expect(env.pr.body).toContain('Author text');
    expect(env.pr.body).toContain('getUser now returns the name.');

    const checkUpdates = env.gh.sent('PATCH', '/check-runs/7');
    expect(checkUpdates.at(-1)!.body).toMatchObject({ status: 'completed', conclusion: 'failure' });
  });

  it('does not review the same commit twice', async () => {
    await reviewPullRequest(context, 'auto');
    await reviewPullRequest(context, 'auto');
    expect(llm.calls).toHaveLength(1);
  });

  it('applies a fix when its checkbox is ticked', async () => {
    await reviewPullRequest(context, 'auto');
    const id = extractState(env.comments[0]!.body, 'test-secret')!.review!.findings[0]!.id;

    await runDashboardActions(context, [`fix:${id}`], 'dev');

    const tree = env.trees[0] as { tree: Array<{ path: string; mode: string; content: string }> };
    expect(tree.tree[0]).toMatchObject({ path: 'src/user.ts', mode: '100644' });
    expect(tree.tree[0]!.content).toContain('  return user?.name ?? null;');
    expect(env.gh.sent('PATCH', '/git/refs/heads/feature')[0]!.body).toMatchObject({ sha: NEW_COMMIT, force: false });
    const dashboard = env.comments[0]!.body;
    expect(dashboard).toContain('✅ Fixed in ddddddd');
    expect(extractState(dashboard, 'test-secret')!.review!.findings[0]!.status).toBe('applied');
  });

  it('answers a mention from a collaborator and pushes the requested change', async () => {
    await handleMention(context, { kind: 'issue', commentId: 555, author: 'dev', request: 'rename getUser to fetchUser' });

    expect(llm.calls.map((call) => call.label)).toEqual(['chat']);
    expect(llm.calls[0]!.prompt).toContain('<request author="dev">\nrename getUser to fetchUser\n</request>');
    const tree = env.trees[0] as { tree: Array<{ content: string }> };
    expect(tree.tree[0]!.content).toContain('export async function fetchUser(');
    const reply = env.comments.at(-1)!.body;
    expect(reply).toContain('Renamed `getUser` to `fetchUser`.');
    expect(reply).toContain('Pushed [ddddddd]');
  });

  it('lets anyone ask when chat.allow is anyone, but keeps commands for collaborators', async () => {
    env.gh.on('GET /repos/acme/app/contents/.lyzard.yml', () => ({
      type: 'file',
      encoding: 'base64',
      content: base64('chat:\n  allow: anyone\n'),
      path: '.lyzard.yml',
    }));
    for (const request of ['pause', 'review', 'fix ci']) {
      await handleMention(context, { kind: 'issue', commentId: 557, author: 'stranger', request });
    }

    expect(llm.calls).toHaveLength(0);
    expect(env.comments.map((comment) => comment.body)).toEqual(
      ['pause', 'review', 'fix ci'].map((request) => `> ${request}\n\nOnly collaborators with write access can use this command.`),
    );
  });

  it('does not let a quoted request carry markers or mentions', async () => {
    llm = fakeLlm({ chat: { reply: 'Done.', edits: [], commit_message: null } });
    context = { ...context, deps: testDeps(llm) };
    await handleMention(context, { kind: 'issue', commentId: 558, author: 'dev', request: 'why <!-- lyzard:dashboard --> @octocat' });

    const reply = env.comments.at(-1)!.body;
    expect(reply).not.toContain('<!-- lyzard:dashboard -->');
    expect(reply).not.toContain('@octocat');
  });

  it('ignores mentions from people without write access', async () => {
    await handleMention(context, { kind: 'issue', commentId: 556, author: 'stranger', request: 'delete everything' });
    expect(llm.calls).toHaveLength(0);
    expect(env.comments).toHaveLength(0);
  });
});

describe('routing in jobs', () => {
  it('reviews a small change on the balanced tier and says so on the dashboard', async () => {
    const env = setup();
    const llm = fakeLlm({ review: REVIEW_OUTPUT });
    await reviewPullRequest({ octokit: env.gh.octokit(), pr: { owner: 'acme', repo: 'app', number: 1 }, deps: testDeps(llm) }, 'auto');
    expect(llm.calls[0]).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'medium' });
    expect(env.comments[0]!.body).toContain('with claude-sonnet-5-5 (auto: small change)');
  });

  it('escalates a review whose findings miss the diff', async () => {
    const env = setup();
    const stray = { ...REVIEW_OUTPUT.findings[0]!, path: 'src/elsewhere.ts' };
    const llm = fakeLlm({
      review: (call: { model: string }) =>
        call.model === 'claude-sonnet-5-5' ? { ...REVIEW_OUTPUT, findings: [stray, stray, stray] } : REVIEW_OUTPUT,
    });
    await reviewPullRequest({ octokit: env.gh.octokit(), pr: { owner: 'acme', repo: 'app', number: 1 }, deps: testDeps(llm) }, 'auto');
    expect(llm.calls.map((call) => call.model)).toEqual(['claude-sonnet-5-5', 'claude-opus-5-5']);
    const state = extractState(env.comments[0]!.body, 'test-secret')!;
    expect(state.review!.findings).toHaveLength(1);
    expect(state.review!.usage!.route).toMatchObject({ tier: 'deep', adjustments: ['escalated'], attempts: 2 });
    expect(env.comments[0]!.body).toContain('escalated after a failed check');
  });

  it('answers a change request on the balanced tier', async () => {
    const env = setup();
    const llm = fakeLlm({ chat: { reply: 'Done.', edits: [], commit_message: null } });
    const context = { octokit: env.gh.octokit(), pr: { owner: 'acme', repo: 'app', number: 1 }, deps: testDeps(llm) };
    await handleMention(context, { kind: 'issue', commentId: 1, author: 'dev', request: 'rename getUser to fetchUser' });
    await handleMention(context, { kind: 'issue', commentId: 2, author: 'dev', request: 'why does getUser await?' });
    expect(llm.calls.map((call) => [call.model, call.effort])).toEqual([
      ['claude-sonnet-5-5', 'high'],
      ['claude-haiku-5-5', 'medium'],
    ]);
  });
});

describe('state ledger', () => {
  function withLedger(ledger: MemoryStateLedger | null) {
    const env = setup();
    const llm = fakeLlm({ review: REVIEW_OUTPUT });
    const context: PrJobContext = {
      octokit: env.gh.octokit(),
      pr: { owner: 'acme', repo: 'app', number: 1 },
      deps: testDeps(llm, ledger),
    };
    return { env, llm, context };
  }

  it('records every saved state and shows the record on the dashboard', async () => {
    const ledger = new MemoryStateLedger();
    const { env, context } = withLedger(ledger);
    await reviewPullRequest(context, 'auto');

    expect(ledger.writes).toBe(2);
    const body = env.comments[0]!.body;
    expect(body).toContain('🔗 State #2 recorded on Stellar memory');
    const record = await ledger.read(ledgerKey(context.pr, 'test-secret'));
    expect(record).toMatchObject({ seq: 2, digest: stateDigest(extractStateToken(body)!), verdict: 3, openFindings: 1, head: HEAD });
  });

  it('discards a replayed older state instead of applying its fix again', async () => {
    const ledger = new MemoryStateLedger();
    const { env, context } = withLedger(ledger);
    await reviewPullRequest(context, 'auto');
    const reviewed = env.comments[0]!.body;
    const id = extractState(reviewed, 'test-secret')!.review!.findings[0]!.id;
    await runDashboardActions(context, [`fix:${id}`], 'dev');
    expect(env.trees).toHaveLength(1);

    // Someone with access to the comment pastes the earlier, validly signed state back and ticks the box again.
    env.comments[0]!.body = reviewed;
    await runDashboardActions(context, [`fix:${id}`], 'dev');

    expect(env.trees).toHaveLength(1);
    const body = env.comments[0]!.body;
    expect(body).toContain('did not match its on-chain record');
    expect(extractState(body, 'test-secret')!.review).toBeNull();
  });

  it('discards a state copied from another pull request', async () => {
    const ledger = new MemoryStateLedger();
    const { env, context } = withLedger(ledger);
    await reviewPullRequest(context, 'auto');
    const copied = env.comments[0]!.body;

    // The same dashboard, validly signed, posted on pull request 2.
    env.gh.on('GET /repos/acme/app/issues/2/comments', () => [{ id: 300, body: copied, user: { login: 'lyzard[bot]' } }]);
    const handle = await loadDashboard({ ...dashboardContext(context), pr: { ...context.pr, number: 2 } });

    expect(handle.state.review).toBeNull();
    expect(handle.state.stateReset).toBe(true);
    expect(handle.commentId).toBe(300);
  });

  it('without a ledger, a state copied from another pull request is still rejected', async () => {
    const { env, context } = withLedger(null);
    await reviewPullRequest(context, 'auto');
    const copied = env.comments[0]!.body;

    env.gh.on('GET /repos/acme/app/issues/2/comments', () => [{ id: 300, body: copied, user: { login: 'lyzard[bot]' } }]);
    const handle = await loadDashboard({ ...dashboardContext(context), pr: { ...context.pr, number: 2 } });

    expect(handle.state.review).toBeNull();
    expect(handle.state.stateReset).toBe(true);
  });

  it('keeps a state signed before states carried their pull request when the ledger vouches for it', async () => {
    const ledger = new MemoryStateLedger();
    const { env, context } = withLedger(ledger);
    await reviewPullRequest(context, 'auto');
    const legacy = extractState(env.comments[0]!.body, 'test-secret')!;
    delete legacy.pr;
    const token = encodeState(legacy, 'test-secret');
    await ledger.write(ledgerKey(context.pr, 'test-secret'), ledgerEntryFor(legacy, token, HEAD));
    env.comments[0]!.body = `<!-- lyzard:dashboard -->\n\n${stateMarker(token)}`;

    const handle = await loadDashboard(dashboardContext(context));

    expect(handle.state.review).not.toBeNull();
    expect(handle.state.stateReset).toBe(false);
  });

  it('without a ledger, starts over quietly from a state signed before states carried their pull request', async () => {
    const { env, context } = withLedger(null);
    await reviewPullRequest(context, 'auto');
    const legacy = extractState(env.comments[0]!.body, 'test-secret')!;
    delete legacy.pr;
    env.comments[0]!.body = `<!-- lyzard:dashboard -->\n\n${stateMarker(encodeState(legacy, 'test-secret'))}`;

    const handle = await loadDashboard(dashboardContext(context));

    expect(handle.state.review).toBeNull();
    expect(handle.state.stateReset).toBe(false);
  });

  it('only treats a bot comment that starts with the marker as the dashboard', async () => {
    const { env, context } = withLedger(new MemoryStateLedger());
    await reviewPullRequest(context, 'auto');
    // A later bot reply that quotes a dashboard (someone pasted one into a mention) is not the dashboard.
    env.comments.push({ id: 400, body: `> quoted\n\n${env.comments[0]!.body}`, user: { login: 'lyzard[bot]' } });

    const handle = await loadDashboard(dashboardContext(context));

    expect(handle.commentId).toBe(100);
    expect(handle.state.review).not.toBeNull();
  });

  it('without a ledger the signature still blocks edits but cannot stop a replay', async () => {
    const { env, context } = withLedger(null);
    await reviewPullRequest(context, 'auto');
    const reviewed = env.comments[0]!.body;
    const id = extractState(reviewed, 'test-secret')!.review!.findings[0]!.id;
    await runDashboardActions(context, [`fix:${id}`], 'dev');

    env.comments[0]!.body = reviewed.replace(/lyzard:state ([A-Za-z0-9_-]+)\./, 'lyzard:state $1x.');
    await runDashboardActions(context, [`fix:${id}`], 'dev');
    expect(env.trees).toHaveLength(1);
    expect(env.comments[0]!.body).toContain('did not match');

    env.comments[0]!.body = reviewed;
    await runDashboardActions(context, [`fix:${id}`], 'dev');
    expect(env.trees).toHaveLength(2);
  });
});

describe('review requests from the web', () => {
  let env: ReturnType<typeof setup>;
  let llm: ReturnType<typeof fakeLlm>;
  let context: PrJobContext;

  beforeEach(() => {
    env = setup();
    env.gh.on('DELETE /repos/acme/app/issues/1/labels/:name', () => []);
    llm = fakeLlm({ review: REVIEW_OUTPUT });
    context = { octokit: env.gh.octokit(), pr: { owner: 'acme', repo: 'app', number: 1 }, deps: testDeps(llm) };
  });

  it('reviews when a collaborator adds the review label, and removes the label', async () => {
    await requestManualReview(context, { requestedBy: 'dev', source: 'label' });

    expect(env.gh.sent('DELETE', `/issues/1/labels/${REVIEW_LABEL.name}`)).toHaveLength(1);
    expect(llm.calls).toHaveLength(1);
    expect(env.comments[0]!.body).toContain('🔁 Review this pull request again <!-- lyzard:action:review -->');
  });

  it('removes the label but does not review for someone without write access', async () => {
    await requestManualReview(context, { requestedBy: 'stranger', source: 'label' });

    expect(env.gh.sent('DELETE', `/issues/1/labels/${REVIEW_LABEL.name}`)).toHaveLength(1);
    expect(llm.calls).toHaveLength(0);
    expect(env.comments).toHaveLength(0);
  });

  it('reviews the same commit again on request, unlike automatic reviews', async () => {
    await reviewPullRequest(context, 'auto');
    await requestManualReview(context, { requestedBy: 'dev', source: 'checkbox' });

    expect(llm.calls).toHaveLength(2);
    expect(env.gh.sent('DELETE', '/labels/')).toHaveLength(0);
  });

  it('puts a "Review again" button on the check run', async () => {
    await requestManualReview(context, { requestedBy: 'dev', source: 'check-run' });

    const completed = env.gh.sent('PATCH', '/check-runs/7').at(-1)!.body as { actions: Array<Record<string, string>> };
    expect(completed.actions).toEqual([
      { label: 'Review again', description: 'Run a new Lyzard review of this commit', identifier: 'lyzard-review' },
    ]);
  });

  it('creates the review label only when the repository lacks it', async () => {
    const gh = new FakeGitHub().on('POST /repos/acme/app/labels', (request) => request.body);
    expect(await ensureReviewLabel(gh.octokit(), { owner: 'acme', repo: 'app' })).toBe(true);
    expect(gh.sent('POST', '/labels')[0]!.body).toEqual(REVIEW_LABEL);

    const existing = new FakeGitHub().on(`GET /repos/acme/app/labels/${REVIEW_LABEL.name}`, () => REVIEW_LABEL);
    expect(await ensureReviewLabel(existing.octokit(), { owner: 'acme', repo: 'app' })).toBe(false);
    expect(existing.sent('POST', '/labels')).toHaveLength(0);
  });
});
