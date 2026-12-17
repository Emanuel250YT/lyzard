import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AppDeps } from '@/app/deps';
import { type Octokit, type PrRef, isStatus, prKey } from '@/github/types';
import type { Language } from '@/i18n/messages';
import { type WebMessages, type WebNotice, languageFromHeader, webMessagesFor } from '@/i18n/web';
import { runProjectJob } from '@/jobs/project';
import { requestManualReview } from '@/jobs/request';
import { type ProjectReport, type ProjectStore, reportDigest, reportLedgerKey } from '@/project/store';
import { ASSETS, type AssetPath } from '@/web/assets';
import type { WebGitHub, WebRepo } from '@/web/github';
import {
  MAX_SESSION_SECONDS,
  OAUTH_COOKIE,
  OAUTH_SECONDS,
  type OAuthState,
  SESSION_COOKIE,
  type WebSession,
  clearCookie,
  csrfToken,
  deriveWebKeys,
  newSessionId,
  parseCookies,
  randomState,
  safeEqual,
  safeReturnTo,
  seal,
  serializeCookie,
  unseal,
  verifyCsrf,
} from '@/web/session';
import { type AnchorCheck, type PageContext, messagePage, reportPage, repositoriesPage, repositoryPage, signInPage } from '@/web/views';

export interface WebAppOptions {
  /** Public origin of the app, e.g. https://lyzard.example.com. */
  publicUrl: string;
  /** Key material for session cookies and CSRF tokens. */
  secret: string;
  github: WebGitHub;
  deps: AppDeps;
  store: ProjectStore;
  appSlug: string;
  /** The default project budget, shown on repository pages (`.lyzard.yml` can change it). */
  maxContextChars: number;
  /** Overrides for tests; by default they run the real jobs. */
  runProject?: (octokit: Octokit, report: ProjectReport) => Promise<void>;
  reviewPullRequest?: (octokit: Octokit, pr: PrRef, requestedBy: string) => Promise<void>;
}

export type WebHandler = (request: IncomingMessage, response: ServerResponse) => Promise<void>;

const NOTICES: ReadonlySet<string> = new Set<WebNotice>(['review-started', 'project-running', 'no-write', 'signed-out', 'sign-in-failed', 'not-found']);
const MAX_FORM_BYTES = 8 * 1024;
const ANCHOR_CACHE_MS = 5 * 60_000;
const OWNER = '[A-Za-z0-9-]{1,39}';
const NAME = '[A-Za-z0-9._-]{1,100}';
const REPO_ROUTE = new RegExp(`^/r/(${OWNER})/(${NAME})(?:/(project|reports/([^/]+)|pulls/(\\d{1,9})/review))?/?$`);

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function readForm(request: IncomingMessage): Promise<URLSearchParams> {
  const type = (request.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
  if (type !== 'application/x-www-form-urlencoded') throw new HttpError(415, 'unsupported form encoding');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > MAX_FORM_BYTES) throw new HttpError(413, 'form too large');
    chunks.push(chunk as Buffer);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}

/**
 * The web app: sign in with GitHub, browse the repositories where Lyzard is installed, ask for a
 * pull request review and run whole-project reviews. Server-rendered HTML, no scripts; every
 * state-changing request is a POST with a session-bound CSRF token and a same-origin check.
 */
export function createWebApp(options: WebAppOptions): WebHandler {
  const keys = deriveWebKeys(options.secret);
  const origin = new URL(options.publicUrl).origin;
  const secure = origin.startsWith('https:');
  const callbackPath = '/auth/callback';
  const { deps, store, github } = options;
  const log = deps.logger.child({ component: 'web' });
  const anchorCache = new Map<string, { at: number; check: AnchorCheck }>();

  const runProject = options.runProject ?? ((octokit, report) => runProjectJob(octokit, deps, store, report));
  const reviewPullRequest =
    options.reviewPullRequest ?? ((octokit, pr, requestedBy) => requestManualReview({ octokit, pr, deps }, { requestedBy, source: 'web' }));

  const securityHeaders = (response: ServerResponse): void => {
    response.setHeader(
      'content-security-policy',
      "default-src 'none'; style-src 'self'; img-src 'self' https://avatars.githubusercontent.com; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    );
    response.setHeader('x-content-type-options', 'nosniff');
    response.setHeader('referrer-policy', 'same-origin');
    response.setHeader('x-frame-options', 'DENY');
    response.setHeader('cross-origin-opener-policy', 'same-origin');
    if (secure) response.setHeader('strict-transport-security', 'max-age=31536000');
  };

  const sendHtml = (response: ServerResponse, status: number, body: string, cookies: string[] = []): void => {
    response.statusCode = status;
    response.setHeader('content-type', 'text/html; charset=utf-8');
    response.setHeader('cache-control', 'no-store');
    if (cookies.length > 0) response.setHeader('set-cookie', cookies);
    response.end(body);
  };

  const redirect = (response: ServerResponse, location: string, cookies: string[] = [], status = 303): void => {
    response.statusCode = status;
    response.setHeader('location', location);
    response.setHeader('cache-control', 'no-store');
    if (cookies.length > 0) response.setHeader('set-cookie', cookies);
    response.end();
  };

  const withNotice = (path: string, notice: WebNotice): string => `${path}?notice=${notice}`;
  const repoPath = (repo: WebRepo): string => `/r/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`;

  function sameOrigin(request: IncomingMessage): boolean {
    const header = request.headers.origin;
    if (typeof header === 'string' && header !== 'null') return header === origin;
    const referer = request.headers.referer;
    return typeof referer === 'string' && (referer === origin || referer.startsWith(`${origin}/`));
  }

  async function findRepo(session: WebSession, owner: string, name: string): Promise<WebRepo | null> {
    const repos = await github.repositories(session.token);
    return repos.find((repo) => repo.owner.toLowerCase() === owner.toLowerCase() && repo.name.toLowerCase() === name.toLowerCase()) ?? null;
  }

  async function anchorCheck(report: ProjectReport): Promise<AnchorCheck> {
    if (report.status !== 'done' || !report.result) return null;
    if (!deps.ledger || !report.anchor) return 'unrecorded';
    // Keyed by the digest too: a report changed on disk is checked again at once.
    const digest = reportDigest(report);
    const cacheKey = `${report.owner}/${report.repo}@${report.id}:${digest}`.toLowerCase();
    const cached = anchorCache.get(cacheKey);
    if (cached && Date.now() - cached.at < ANCHOR_CACHE_MS) return cached.check;
    let check: AnchorCheck;
    try {
      const record = await deps.ledger.read(reportLedgerKey(report, deps.stateSecret));
      check = !record ? 'unrecorded' : record.digest === digest ? 'verified' : 'mismatch';
    } catch (error) {
      log.warn({ err: error, report: report.id }, 'could not read the report record on the ledger');
      return null;
    }
    anchorCache.set(cacheKey, { at: Date.now(), check });
    if (anchorCache.size > 1000) anchorCache.delete(anchorCache.keys().next().value!);
    return check;
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    securityHeaders(response);
    const url = new URL(request.url ?? '/', origin);
    const method = request.method ?? 'GET';
    const path = url.pathname;

    if (method === 'GET' && path in ASSETS) {
      const asset = ASSETS[path as AssetPath];
      response.setHeader('etag', asset.etag);
      response.setHeader('cache-control', 'public, max-age=3600');
      if (request.headers['if-none-match'] === asset.etag) {
        response.statusCode = 304;
        response.end();
        return;
      }
      response.setHeader('content-type', asset.type);
      response.end(asset.body);
      return;
    }

    const language: Language = languageFromHeader(request.headers['accept-language']);
    const m: WebMessages = webMessagesFor(language);
    const cookies = parseCookies(request.headers.cookie);
    const sealed = cookies.get(SESSION_COOKIE);
    const session = sealed ? unseal<WebSession>(sealed, keys.encryption) : null;
    const noticeParam = url.searchParams.get('notice');
    const context: PageContext = {
      m,
      language,
      session,
      csrf: session ? csrfToken(session, keys) : null,
      path,
      notice: noticeParam && NOTICES.has(noticeParam) ? (noticeParam as WebNotice) : null,
    };
    const fail = (status: number, message: string): void => sendHtml(response, status, messagePage(context, String(status), message));

    // Signing in and out.
    if (method === 'GET' && path === '/login') {
      const oauth: OAuthState = { state: randomState(), returnTo: safeReturnTo(url.searchParams.get('next')) };
      redirect(response, github.authorizeUrl(oauth.state), [serializeCookie(OAUTH_COOKIE, seal(oauth, keys.encryption, OAUTH_SECONDS), { maxAge: OAUTH_SECONDS, secure })], 302);
      return;
    }
    if (method === 'GET' && path === callbackPath) {
      const sealedState = cookies.get(OAUTH_COOKIE);
      const oauth = sealedState ? unseal<OAuthState>(sealedState, keys.encryption) : null;
      const code = url.searchParams.get('code');
      const state = url.searchParams.get('state');
      const clearState = clearCookie(OAUTH_COOKIE, secure);
      if (!oauth || !code || !state || !safeEqual(state, oauth.state)) {
        redirect(response, withNotice('/', 'sign-in-failed'), [clearState]);
        return;
      }
      try {
        const grant = await github.exchangeCode(code);
        const user = await github.user(grant.token);
        const fresh: WebSession = { id: newSessionId(), login: user.login, userId: user.id, name: user.name, avatarUrl: user.avatarUrl, token: grant.token };
        const ttl = Math.min(MAX_SESSION_SECONDS, Math.max(60, (grant.expiresIn ?? MAX_SESSION_SECONDS) - 60));
        log.info({ user: user.login }, 'signed in');
        redirect(response, oauth.returnTo, [clearState, serializeCookie(SESSION_COOKIE, seal(fresh, keys.encryption, ttl), { maxAge: ttl, secure })]);
      } catch (error) {
        log.warn({ err: error }, 'sign in failed');
        redirect(response, withNotice('/', 'sign-in-failed'), [clearState]);
      }
      return;
    }
    if (method === 'POST' && path === '/logout') {
      const form = await readForm(request);
      if (!session || !sameOrigin(request) || !verifyCsrf(session, keys, form.get('_csrf') ?? undefined)) {
        fail(403, m.forbidden);
        return;
      }
      redirect(response, withNotice('/', 'signed-out'), [clearCookie(SESSION_COOKIE, secure)]);
      return;
    }

    if (method === 'GET' && path === '/') {
      if (!session) {
        sendHtml(response, 200, signInPage(context));
        return;
      }
      sendHtml(response, 200, repositoriesPage(context, await github.repositories(session.token), options.appSlug));
      return;
    }

    const match = REPO_ROUTE.exec(path);
    if (!match) {
      fail(404, m.notFound);
      return;
    }
    if (!session) {
      if (method === 'GET') redirect(response, `/login?next=${encodeURIComponent(path)}`, [], 302);
      else fail(403, m.forbidden);
      return;
    }
    const [, owner = '', name = '', action, reportId, pullNumber] = match;

    if (method === 'POST') {
      const form = await readForm(request);
      if (!sameOrigin(request) || !verifyCsrf(session, keys, form.get('_csrf') ?? undefined)) {
        fail(403, m.forbidden);
        return;
      }
      const repo = await findRepo(session, owner, name);
      if (!repo) {
        redirect(response, withNotice('/', 'not-found'));
        return;
      }
      if (!repo.canWrite) {
        redirect(response, withNotice(repoPath(repo), 'no-write'));
        return;
      }

      if (pullNumber) {
        const pr: PrRef = { owner: repo.owner, repo: repo.name, number: Number(pullNumber) };
        const octokit = await github.installation(repo);
        deps.queue.enqueue(prKey(pr), () => reviewPullRequest(octokit, pr, session.login), 'manual-review');
        log.info({ user: session.login, pr: prKey(pr) }, 'pull request review requested from the web');
        redirect(response, withNotice(repoPath(repo), 'review-started'));
        return;
      }

      if (action === 'project') {
        const branch = form.get('branch') ?? '';
        const branches = await github.branches(repo);
        if (!branches.includes(branch)) {
          fail(400, m.notFound);
          return;
        }
        const running = store.active(repo.owner, repo.name);
        if (running) {
          redirect(response, withNotice(`${repoPath(repo)}/reports/${running.id}`, 'project-running'));
          return;
        }
        const report = store.create({ owner: repo.owner, repo: repo.name, branch, requestedBy: session.login, language });
        const octokit = await github.installation(repo);
        deps.queue.enqueue(`project:${repo.owner}/${repo.name}`.toLowerCase(), () => runProject(octokit, report));
        log.info({ user: session.login, repo: `${repo.owner}/${repo.name}`, branch, report: report.id }, 'project review requested');
        redirect(response, `${repoPath(repo)}/reports/${report.id}`);
        return;
      }
      fail(404, m.notFound);
      return;
    }

    if (method !== 'GET' || pullNumber || action === 'project') {
      fail(405, m.notFound);
      return;
    }
    const repo = await findRepo(session, owner, name);
    if (!repo) {
      redirect(response, withNotice('/', 'not-found'));
      return;
    }
    if (reportId) {
      const report = store.get(repo.owner, repo.name, reportId);
      if (!report) {
        fail(404, m.notFound);
        return;
      }
      sendHtml(response, 200, reportPage(context, repo, report, await anchorCheck(report)));
      return;
    }
    const [branches, pulls] = await Promise.all([github.branches(repo), github.pullRequests(repo)]);
    sendHtml(
      response,
      200,
      repositoryPage(context, { repo, branches, pulls, reports: store.list(repo.owner, repo.name), maxContextChars: options.maxContextChars }),
    );
  }

  return async (request, response) => {
    try {
      await handle(request, response);
    } catch (error) {
      if (response.headersSent) {
        response.end();
        return;
      }
      const m = webMessagesFor(languageFromHeader(request.headers['accept-language']));
      const context: PageContext = { m, language: 'en', session: null, csrf: null, path: '/', notice: null };
      if (error instanceof HttpError) {
        sendHtml(response, error.status, messagePage(context, String(error.status), m.forbidden));
        return;
      }
      if (isStatus(error, 401)) {
        // The GitHub token expired or was revoked: sign in again.
        redirect(response, '/login', [clearCookie(SESSION_COOKIE, secure)], 302);
        return;
      }
      log.error({ err: error, path: request.url }, 'web request failed');
      sendHtml(response, 500, messagePage(context, '500', m.serverError));
    }
  };
}
