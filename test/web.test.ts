import { mkdtempSync, rmSync } from 'node:fs';
import { type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppDeps } from '@/app/deps';
import type { Octokit, PrRef } from '@/github/types';
import { languageFromHeader } from '@/i18n/web';
import { MemoryStateLedger } from '@/ledger/memory';
import { type ProjectReport, ProjectStore, reportLedgerEntry, reportLedgerKey } from '@/project/store';
import type { WebGitHub, WebRepo } from '@/web/github';
import { escapeHtml, markdown } from '@/web/html';
import { createWebApp } from '@/web/server';
import {
  SESSION_COOKIE,
  type WebSession,
  csrfToken,
  deriveWebKeys,
  parseCookies,
  safeReturnTo,
  seal,
  unseal,
  verifyCsrf,
} from '@/web/session';
import { fakeLlm, testDeps } from '@test/helpers';

describe('web sessions', () => {
  const keys = deriveWebKeys('secret');

  it('seals values that cannot be read, altered or used after they expire', () => {
    const token = seal({ login: 'dev' }, keys.encryption, 60, 1_000_000);
    expect(token).not.toContain('dev');
    expect(unseal(token, keys.encryption, 1_000_000)).toEqual({ login: 'dev' });
    expect(unseal(token, deriveWebKeys('other').encryption, 1_000_000)).toBeNull();
    const altered = `${token.slice(0, -2)}${token.endsWith('A') ? 'B' : 'A'}`;
    expect(unseal(altered, keys.encryption, 1_000_000)).toBeNull();
    expect(unseal(token, keys.encryption, 1_000_000 + 61_000)).toBeNull();
  });

  it('binds CSRF tokens to the session', () => {
    expect(verifyCsrf({ id: 'a' }, keys, csrfToken({ id: 'a' }, keys))).toBe(true);
    expect(verifyCsrf({ id: 'b' }, keys, csrfToken({ id: 'a' }, keys))).toBe(false);
    expect(verifyCsrf({ id: 'a' }, keys, undefined)).toBe(false);
  });

  it('only returns to local paths after signing in', () => {
    expect(safeReturnTo('/r/acme/app')).toBe('/r/acme/app');
    expect(safeReturnTo('//evil.example')).toBe('/');
    expect(safeReturnTo('/\\evil.example')).toBe('/');
    expect(safeReturnTo('https://evil.example')).toBe('/');
    // Dot segments that normalize into a protocol-relative URL.
    expect(safeReturnTo('/.//evil.example')).toBe('/');
    expect(safeReturnTo('/a/..//evil.example')).toBe('/');
    expect(safeReturnTo('/%2e//evil.example')).toBe('/');
    expect(safeReturnTo('/r/acme/../acme/app?tab=reports')).toBe('/r/acme/app?tab=reports');
  });

  it('picks Spanish only when the browser prefers it', () => {
    expect(languageFromHeader('es-AR,es;q=0.9,en;q=0.8')).toBe('es');
    expect(languageFromHeader('en-US,en;q=0.9,es;q=0.8')).toBe('en');
    expect(languageFromHeader(undefined)).toBe('en');
  });
});

describe('model text on the web', () => {
  it('escapes HTML and allows only a little Markdown', () => {
    const rendered = markdown('Use `<b>` here.\n\n- **one** <script>alert(1)</script>\n- [two](javascript:alert(1))').value;
    expect(rendered).toContain('<code>&lt;b&gt;</code>');
    expect(rendered).toContain('<strong>one</strong> &lt;script&gt;');
    expect(rendered).not.toContain('<a ');
    expect(rendered).not.toContain('<script>');
    expect(escapeHtml('"\'&')).toBe('&quot;&#39;&amp;');
  });

  it('redacts credentials', () => {
    expect(markdown(`The key sk-ant-${'a'.repeat(30)} is committed.`).value).toContain('[redacted]');
  });
});

const ORIGIN = 'http://lyzard.test';
const SECRET = 'web-secret';

const repo = (overrides: Partial<WebRepo> = {}): WebRepo => ({
  installationId: 1,
  owner: 'acme',
  name: 'app',
  private: true,
  archived: false,
  description: 'The app',
  defaultBranch: 'main',
  canWrite: true,
  htmlUrl: 'https://github.com/acme/app',
  ...overrides,
});

class FakeWebGitHub implements WebGitHub {
  repos: WebRepo[] = [repo(), repo({ owner: 'acme', name: 'docs', canWrite: false })];
  codes = new Map([['good-code', 'user-token']]);

  authorizeUrl(state: string): string {
    return `https://github.com/login/oauth/authorize?state=${state}`;
  }

  async exchangeCode(code: string) {
    const token = this.codes.get(code);
    if (!token) throw new Error('bad code');
    return { token, expiresIn: 28_800 };
  }

  async user() {
    return { id: 7, login: 'dev', name: 'Dev', avatarUrl: 'https://avatars.githubusercontent.com/u/7?v=4' };
  }

  async repositories() {
    return this.repos;
  }

  async branches() {
    return ['main', 'dev'];
  }

  async pullRequests() {
    return [{ number: 4, title: 'Add <b>login</b>', author: 'dev', headRef: 'login', draft: false, updatedAt: '2026-12-17T10:00:00Z', htmlUrl: 'https://github.com/acme/app/pull/4' }];
  }

  async installation() {
    return {} as Octokit;
  }
}

describe('web app', () => {
  let server: Server;
  let base: string;
  let root: string;
  let store: ProjectStore;
  let github: FakeWebGitHub;
  let deps: AppDeps;
  let ledger: MemoryStateLedger;
  let projects: ProjectReport[];
  let reviews: Array<{ pr: PrRef; by: string }>;
  const keys = deriveWebKeys(SECRET);
  const session: WebSession = { id: 'sess', login: 'dev', userId: 7, name: 'Dev', avatarUrl: 'https://avatars.githubusercontent.com/u/7?v=4', token: 'user-token' };
  const cookie = `${SESSION_COOKIE}=${seal(session, keys.encryption, 3600)}`;
  const csrf = csrfToken(session, keys);

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'lyzard-web-'));
    store = new ProjectStore(root);
    github = new FakeWebGitHub();
    ledger = new MemoryStateLedger();
    deps = testDeps(fakeLlm({}), ledger);
    projects = [];
    reviews = [];
    const handler = createWebApp({
      publicUrl: ORIGIN,
      secret: SECRET,
      github,
      deps,
      store,
      appSlug: 'lyzard',
      maxContextChars: 1_200_000,
      runProject: async (_octokit, report) => {
        projects.push(report);
      },
      reviewPullRequest: async (_octokit, pr, by) => {
        reviews.push({ pr, by });
      },
    });
    server = createServer((request, response) => void handler(request, response));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
    rmSync(root, { recursive: true, force: true });
  });

  const get = (path: string, headers: Record<string, string> = {}) => fetch(`${base}${path}`, { headers, redirect: 'manual' });
  const post = (path: string, fields: Record<string, string>, headers: Record<string, string> = {}) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: ORIGIN, cookie, ...headers },
      body: new URLSearchParams(fields).toString(),
    });

  it('shows the sign-in page with a strict content security policy', async () => {
    const response = await get('/');
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('Sign in with GitHub');
    expect(response.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(response.headers.get('x-frame-options')).toBe('DENY');
  });

  it('signs in with GitHub and lists the repositories', async () => {
    const login = await get('/login?next=/r/acme/app');
    expect(login.status).toBe(302);
    const state = new URL(login.headers.get('location')!).searchParams.get('state')!;
    const oauthCookie = login.headers.get('set-cookie')!.split(';')[0]!;

    const forged = await get(`/auth/callback?code=good-code&state=wrong`, { cookie: oauthCookie });
    expect(forged.headers.get('location')).toBe('/?notice=sign-in-failed');

    const callback = await get(`/auth/callback?code=good-code&state=${state}`, { cookie: oauthCookie });
    expect(callback.status).toBe(303);
    expect(callback.headers.get('location')).toBe('/r/acme/app');
    const sessionCookie = callback.headers.getSetCookie().find((value) => value.startsWith(`${SESSION_COOKIE}=`))!;
    expect(sessionCookie).toContain('HttpOnly');
    const sealed = parseCookies(sessionCookie.split(';')[0]).get(SESSION_COOKIE)!;
    expect(unseal<WebSession>(sealed, keys.encryption)).toMatchObject({ login: 'dev', token: 'user-token' });

    const home = await get('/', { cookie: sessionCookie.split(';')[0]! });
    const page = await home.text();
    expect(page).toContain('acme/app');
    expect(page).toContain('read only');
  });

  it('sends visitors without a session to sign in', async () => {
    const response = await get('/r/acme/app');
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/login?next=%2Fr%2Facme%2Fapp');
  });

  it('shows a repository with its branches and pull requests, escaping their text', async () => {
    const page = await (await get('/r/acme/app', { cookie })).text();
    expect(page).toContain('<option value="dev">dev</option>');
    expect(page).toContain('#4 Add &lt;b&gt;login&lt;/b&gt;');
    expect(page).toContain(`name="_csrf" value="${csrf}"`);
  });

  it('does not show repositories the user cannot open', async () => {
    const response = await get('/r/other/secret', { cookie });
    expect(response.headers.get('location')).toBe('/?notice=not-found');
  });

  it('rejects forms without the CSRF token or from another origin', async () => {
    expect((await post('/r/acme/app/project', { branch: 'main' })).status).toBe(403);
    expect((await post('/r/acme/app/project', { branch: 'main', _csrf: csrf }, { origin: 'https://evil.example' })).status).toBe(403);
    expect(projects).toHaveLength(0);
  });

  it('starts one project review at a time', async () => {
    const first = await post('/r/acme/app/project', { branch: 'dev', _csrf: csrf });
    expect(first.status).toBe(303);
    const location = first.headers.get('location')!;
    expect(location).toMatch(/^\/r\/acme\/app\/reports\/\d{17}-[0-9a-f]{6}$/);
    await deps.queue.onIdle();
    expect(projects).toHaveLength(1);
    expect(projects[0]).toMatchObject({ branch: 'dev', requestedBy: 'dev', status: 'queued' });

    const second = await post('/r/acme/app/project', { branch: 'main', _csrf: csrf });
    expect(second.headers.get('location')).toBe(`${location}?notice=project-running`);

    const running = await (await get(location, { cookie })).text();
    expect(running).toContain('http-equiv="refresh"');
  });

  it('refuses branches that do not exist and users without write access', async () => {
    expect((await post('/r/acme/app/project', { branch: 'nope', _csrf: csrf })).status).toBe(400);
    const readOnly = await post('/r/acme/docs/project', { branch: 'main', _csrf: csrf });
    expect(readOnly.headers.get('location')).toBe('/r/acme/docs?notice=no-write');
    expect(projects).toHaveLength(0);
  });

  it('asks for a pull request review', async () => {
    const response = await post('/r/acme/app/pulls/4/review', { _csrf: csrf });
    expect(response.headers.get('location')).toBe('/r/acme/app?notice=review-started');
    await deps.queue.onIdle();
    expect(reviews).toEqual([{ pr: { owner: 'acme', repo: 'app', number: 4 }, by: 'dev' }]);
  });

  it('shows a finished report, escaped, with its Stellar record checked', async () => {
    const report = store.create({ owner: 'acme', repo: 'app', branch: 'main', requestedBy: 'dev', language: 'en' });
    report.status = 'done';
    report.sha = 'a'.repeat(40);
    report.result = {
      summary: 'Small app. <img src=x onerror=alert(1)>',
      architecture: 'One module.',
      strengths: ['Typed.'],
      risk: 'high',
      findings: [
        { id: 'f1', path: 'src/auth.ts', startLine: 3, endLine: 5, severity: 'critical', category: 'security', title: 'Token in `localStorage`', explanation: 'XSS reads it.', recommendation: 'Use an HttpOnly cookie.' },
      ],
      recommendations: ['Move the token.'],
    };
    const receipt = await ledger.write(reportLedgerKey(report, deps.stateSecret), reportLedgerEntry(report));
    report.anchor = { network: ledger.network, seq: receipt.seq, txUrl: null };
    store.save(report);

    const page = await (await get(`/r/acme/app/reports/${report.id}`, { cookie })).text();
    expect(page).toContain('High overall risk, 1 finding');
    expect(page).toContain('<span class="scale critical"></span>');
    expect(page).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(page).toContain('Token in <code>localStorage</code>');
    expect(page).toContain('https://github.com/acme/app/blob/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/src/auth.ts#L3-L5');
    expect(page).toContain('this report matches the record');

    // The same report edited on disk no longer matches its record.
    report.result.risk = 'low';
    store.save(report);
    const edited = await (await get(`/r/acme/app/reports/${report.id}`, { cookie, 'accept-language': 'en' })).text();
    expect(edited).toContain('Low overall risk');
    expect(edited).toContain('does not match its record on Stellar');
  });

  it('serves its assets with caching and answers unknown paths with 404', async () => {
    const css = await get('/assets/lyzard.css');
    expect(css.headers.get('content-type')).toContain('text/css');
    const etag = css.headers.get('etag')!;
    expect((await get('/assets/lyzard.css', { 'if-none-match': etag })).status).toBe(304);
    expect((await get('/nope')).status).toBe(404);
  });
});
