import { type App, type Octokit, Octokit as UserOctokit } from 'octokit';

export interface WebUser {
  id: number;
  login: string;
  name: string | null;
  avatarUrl: string;
}

export interface WebRepo {
  installationId: number;
  owner: string;
  name: string;
  private: boolean;
  archived: boolean;
  description: string | null;
  defaultBranch: string;
  /** The signed-in user can push: admin, maintain or write. */
  canWrite: boolean;
  htmlUrl: string;
}

export interface WebPull {
  number: number;
  title: string;
  author: string;
  headRef: string;
  draft: boolean;
  updatedAt: string;
  htmlUrl: string;
}

export interface TokenGrant {
  token: string;
  /** Seconds until the token expires, when GitHub says. */
  expiresIn: number | null;
}

/** What the web app needs from GitHub. The real one is `GitHubWeb`; tests use a fake. */
export interface WebGitHub {
  authorizeUrl(state: string): string;
  exchangeCode(code: string): Promise<TokenGrant>;
  user(token: string): Promise<WebUser>;
  /** Repositories where Lyzard is installed and the user has access, with the user's permission. */
  repositories(token: string): Promise<WebRepo[]>;
  branches(repo: WebRepo): Promise<string[]>;
  pullRequests(repo: WebRepo): Promise<WebPull[]>;
  /** Lyzard's own client for a repository, to run jobs. */
  installation(repo: WebRepo): Promise<Octokit>;
}

export class OAuthError extends Error {}

const REPOSITORY_CACHE_MS = 60_000;
const MAX_INSTALLATIONS = 20;
const MAX_REPOSITORIES = 300;

/**
 * GitHub through the GitHub App: users sign in with the app's OAuth flow (user-to-server tokens),
 * and every repository list comes from the app's installations, so the web app only ever shows
 * repositories where Lyzard is installed and the user already has access.
 */
export class GitHubWeb implements WebGitHub {
  private readonly cache = new Map<string, { at: number; repos: WebRepo[] }>();

  constructor(
    private readonly app: App,
    private readonly clientId: string,
    private readonly clientSecret: string,
    private readonly callbackUrl: string,
  ) {}

  authorizeUrl(state: string): string {
    const url = new URL('https://github.com/login/oauth/authorize');
    url.searchParams.set('client_id', this.clientId);
    url.searchParams.set('redirect_uri', this.callbackUrl);
    url.searchParams.set('state', state);
    url.searchParams.set('allow_signup', 'false');
    return url.toString();
  }

  async exchangeCode(code: string): Promise<TokenGrant> {
    const response = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ client_id: this.clientId, client_secret: this.clientSecret, code, redirect_uri: this.callbackUrl }),
      signal: AbortSignal.timeout(15_000),
    });
    const data = (await response.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
    if (!response.ok || !data.access_token) throw new OAuthError(data.error ?? `GitHub answered ${response.status}`);
    return { token: data.access_token, expiresIn: typeof data.expires_in === 'number' ? data.expires_in : null };
  }

  async user(token: string): Promise<WebUser> {
    const { data } = await new UserOctokit({ auth: token }).rest.users.getAuthenticated();
    return { id: Number(data.id), login: data.login, name: data.name ?? null, avatarUrl: data.avatar_url };
  }

  async repositories(token: string): Promise<WebRepo[]> {
    const cached = this.cache.get(token);
    if (cached && Date.now() - cached.at < REPOSITORY_CACHE_MS) return cached.repos;

    const octokit = new UserOctokit({ auth: token });
    const repos: WebRepo[] = [];
    const { data } = await octokit.rest.apps.listInstallationsForAuthenticatedUser({ per_page: MAX_INSTALLATIONS });
    for (const installation of data.installations) {
      const list = await octokit.paginate(octokit.rest.apps.listInstallationReposForAuthenticatedUser, {
        installation_id: installation.id,
        per_page: 100,
      });
      for (const repo of list.slice(0, MAX_REPOSITORIES)) {
        const permissions = repo.permissions;
        repos.push({
          installationId: Number(installation.id),
          owner: repo.owner.login,
          name: repo.name,
          private: repo.private,
          archived: repo.archived ?? false,
          description: repo.description ?? null,
          defaultBranch: repo.default_branch ?? 'main',
          canWrite: Boolean(permissions?.admin || permissions?.maintain || permissions?.push),
          htmlUrl: repo.html_url,
        });
      }
    }
    repos.sort((a, b) => `${a.owner}/${a.name}`.localeCompare(`${b.owner}/${b.name}`));
    this.cache.set(token, { at: Date.now(), repos });
    for (const [key, entry] of this.cache) if (Date.now() - entry.at > REPOSITORY_CACHE_MS) this.cache.delete(key);
    return repos;
  }

  async branches(repo: WebRepo): Promise<string[]> {
    const octokit = await this.installation(repo);
    const data = await octokit.paginate(octokit.rest.repos.listBranches, { owner: repo.owner, repo: repo.name, per_page: 100 });
    const names = data.map((branch) => branch.name);
    // The default branch first, the rest alphabetically.
    return [repo.defaultBranch, ...names.filter((name) => name !== repo.defaultBranch).sort()];
  }

  async pullRequests(repo: WebRepo): Promise<WebPull[]> {
    const octokit = await this.installation(repo);
    const { data } = await octokit.rest.pulls.list({ owner: repo.owner, repo: repo.name, state: 'open', sort: 'updated', direction: 'desc', per_page: 50 });
    return data.map((pull) => ({
      number: pull.number,
      title: pull.title,
      author: pull.user?.login ?? 'ghost',
      headRef: pull.head.ref,
      draft: pull.draft ?? false,
      updatedAt: pull.updated_at,
      htmlUrl: pull.html_url,
    }));
  }

  async installation(repo: WebRepo): Promise<Octokit> {
    return this.app.getInstallationOctokit(repo.installationId);
  }
}
