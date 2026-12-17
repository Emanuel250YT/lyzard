import type { Logger } from '@/core/logger';
import { truncate } from '@/core/text';
import { type AnchorInfo, DASHBOARD_MARKER, type RenderOptions, renderDashboardBody } from '@/dashboard/render';
import {
  type DashboardState,
  decodeState,
  emptyState,
  encodeState,
  extractStateToken,
  stateMarker,
} from '@/dashboard/state';
import type { Octokit, PrRef } from '@/github/types';
import { type StateLedger, ledgerEntryFor, ledgerKey, stateDigest } from '@/ledger/types';

/** GitHub rejects comments longer than 65,536 characters. */
const MAX_COMMENT_LENGTH = 65_000;

/** Longest anchor line the footer can show, used to size the comment before the ledger write. */
const ANCHOR_PLACEHOLDER: AnchorInfo = {
  network: 'mainnet',
  seq: 999_999_999_999,
  txHash: 'f'.repeat(64),
  txUrl: `https://stellar.expert/explorer/public/tx/${'f'.repeat(64)}`,
  contractId: `C${'A'.repeat(55)}`,
  contractUrl: `https://stellar.expert/explorer/public/contract/C${'A'.repeat(55)}`,
};

/** Where a state is recorded, for the footer: the contract always, the transaction after a write. */
function anchorInfo(ledger: StateLedger, seq: number, txHash: string | null): AnchorInfo {
  return {
    network: ledger.network,
    seq,
    txHash,
    txUrl: txHash ? ledger.txUrl(txHash) : null,
    contractId: ledger.contractId,
    contractUrl: ledger.contractUrl(),
  };
}

export interface DashboardHandle {
  state: DashboardState;
  commentId: number | null;
  /** How many comments were posted after the dashboard (to decide whether it got buried). */
  commentsAfter: number;
  /** The ledger record of the latest save, when a ledger is configured. */
  anchor: AnchorInfo | null;
}

export interface DashboardContext {
  octokit: Octokit;
  pr: PrRef;
  botLogin: string;
  secret: string;
  ledger: StateLedger | null;
  logger: Logger;
}

/** The pull request key stored in (and checked against) every signed state. */
export function statePrKey(pr: PrRef): string {
  return `${pr.owner}/${pr.repo}#${pr.number}`.toLowerCase();
}

/**
 * Reads the dashboard comment and the state it carries. The state is only trusted when its
 * signature is valid and, with a ledger, when its digest is the one recorded on chain: anything
 * else (an edited comment, an older state pasted back, a state copied from another pull request)
 * is discarded and Lyzard starts over.
 */
export async function loadDashboard(context: DashboardContext): Promise<DashboardHandle> {
  const comments = await context.octokit.paginate(context.octokit.rest.issues.listComments, {
    owner: context.pr.owner,
    repo: context.pr.repo,
    issue_number: context.pr.number,
    per_page: 100,
  });
  // The dashboard always starts with its marker; a bot reply that merely quotes it is not one.
  const index = comments.findLastIndex(
    (comment) => comment.user?.login === context.botLogin && (comment.body ?? '').startsWith(DASHBOARD_MARKER),
  );
  const comment = index === -1 ? undefined : comments[index];
  const record = context.ledger ? await context.ledger.read(ledgerKey(context.pr, context.secret)) : null;
  const anchor = record && context.ledger ? anchorInfo(context.ledger, record.seq, null) : null;
  if (!comment) return { state: emptyState(), commentId: null, commentsAfter: 0, anchor };

  const token = extractStateToken(comment.body ?? '');
  let state = token ? decodeState(token, context.secret) : null;
  let rejected = token !== null && state === null;
  if (state && state.pr === undefined && !context.ledger) {
    // Signed by a version that did not bind states to their pull request. With a ledger, the
    // per-PR on-chain digest below binds it; without one it could have been copied, so start over
    // quietly (this is an upgrade, not tampering).
    context.logger.info({ pr: statePrKey(context.pr) }, 'dashboard state from an older version; starting over');
    state = null;
  } else if (state && state.pr !== undefined && state.pr !== statePrKey(context.pr)) {
    state = null;
    rejected = true;
  }
  if (state && context.ledger && record?.digest !== stateDigest(token!)) {
    state = null;
    rejected = true;
  }
  if (rejected) {
    context.logger.warn(
      { pr: `${context.pr.owner}/${context.pr.repo}#${context.pr.number}`, onChainSeq: record?.seq ?? null },
      'dashboard state failed its integrity check; discarding it',
    );
  }
  return {
    state: state ?? { ...emptyState(), stateReset: rejected },
    commentId: Number(comment.id),
    commentsAfter: comments.length - index - 1,
    anchor,
  };
}

/** Drops the bulkiest optional parts of the state until the comment fits. */
function shrink(state: DashboardState, level: number): DashboardState {
  const copy = structuredClone(state);
  if (copy.review) {
    // Without these the next review is a full one: slower, never wrong.
    if (level >= 1) delete copy.review.walkthrough;
    if (level >= 2) delete copy.review.reviewedFiles;
    copy.review.findings = copy.review.findings.map((finding) => ({
      ...finding,
      explanation: level >= 2 ? truncate(finding.explanation, 600) : finding.explanation,
      fix: level >= 3 || (level >= 1 && (finding.severity === 'nit' || finding.severity === 'minor')) ? null : finding.fix,
    }));
  }
  if (copy.ci && level >= 2) {
    copy.ci.groups = copy.ci.groups.map((group) => ({ ...group, evidence: truncate(group.evidence, 800) }));
  }
  if (copy.ci && level >= 3) copy.ci.groups = copy.ci.groups.map((group) => ({ ...group, edits: [] }));
  return copy;
}

/** The state as it will be stored (possibly shrunk to fit) and its signed token. */
export interface PreparedDashboard {
  state: DashboardState;
  token: string;
  truncateBody: boolean;
}

export function composeDashboard(prepared: PreparedDashboard, options: RenderOptions): string {
  const rendered = renderDashboardBody(prepared.state, options);
  return `${prepared.truncateBody ? truncate(rendered, 40_000) : rendered}\n\n${stateMarker(prepared.token)}`;
}

/** Picks the least-shrunk state whose comment fits, sized for the longest possible anchor line. */
export function prepareDashboard(state: DashboardState, options: RenderOptions, secret: string): PreparedDashboard {
  const sizing = { ...options, anchor: ANCHOR_PLACEHOLDER };
  for (let level = 0; level <= 3; level += 1) {
    const candidate = shrink(state, level);
    const prepared = { state: candidate, token: encodeState(candidate, secret), truncateBody: false };
    if (composeDashboard(prepared, sizing).length <= MAX_COMMENT_LENGTH) return prepared;
  }
  const minimal = shrink(state, 3);
  return { state: minimal, token: encodeState(minimal, secret), truncateBody: true };
}

export function buildDashboardComment(state: DashboardState, options: RenderOptions, secret: string): string {
  return composeDashboard(prepareDashboard(state, options, secret), options);
}

/**
 * Records the state on the ledger first, then writes the comment. If the comment write fails, the
 * comment and the ledger disagree and the next load starts over: it never trusts an unrecorded state.
 */
export async function saveDashboard(
  context: DashboardContext,
  handle: DashboardHandle,
  options: RenderOptions,
  { reposition = false }: { reposition?: boolean } = {},
): Promise<void> {
  handle.state.pr = statePrKey(context.pr);
  const prepared = prepareDashboard(handle.state, options, context.secret);
  if (context.ledger) {
    const receipt = await context.ledger.write(
      ledgerKey(context.pr, context.secret),
      ledgerEntryFor(prepared.state, prepared.token, options.headSha ?? ''),
    );
    handle.anchor = anchorInfo(context.ledger, receipt.seq, receipt.txHash);
  }
  const body = composeDashboard(prepared, { ...options, anchor: handle.anchor });
  const { octokit, pr } = context;

  if (handle.commentId !== null && reposition && handle.commentsAfter > 3) {
    await octokit.rest.issues.deleteComment({ owner: pr.owner, repo: pr.repo, comment_id: handle.commentId });
    handle.commentId = null;
  }
  if (handle.commentId === null) {
    const { data } = await octokit.rest.issues.createComment({
      owner: pr.owner,
      repo: pr.repo,
      issue_number: pr.number,
      body,
    });
    handle.commentId = Number(data.id);
    handle.commentsAfter = 0;
    return;
  }
  await octokit.rest.issues.updateComment({ owner: pr.owner, repo: pr.repo, comment_id: handle.commentId, body });
}
