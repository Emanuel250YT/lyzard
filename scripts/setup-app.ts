/**
 * Registers the Lyzard GitHub App with GitHub's manifest flow and writes its credentials to .env:
 *   npm run setup -- --webhook-url https://lyzard.example.com/api/github/webhooks [--org my-org] [--name Lyzard]
 * It only runs a local page for the browser redirect; the bot itself runs on your server.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { parseArgs } from 'node:util';
import { Octokit } from 'octokit';
import { upsertEnvContent } from '@/config/env-file';

const { values } = parseArgs({
  options: {
    'webhook-url': { type: 'string' },
    org: { type: 'string' },
    name: { type: 'string', default: 'Lyzard' },
    homepage: { type: 'string', default: 'https://github.com' },
    port: { type: 'string', default: '3999' },
    public: { type: 'boolean', default: false },
  },
});

const webhookUrl = values['webhook-url'];
if (!webhookUrl || !/^https:\/\//.test(webhookUrl)) {
  console.error('Pass the public HTTPS URL where Lyzard will receive webhooks, for example:');
  console.error('  npm run setup -- --webhook-url https://lyzard.example.com/api/github/webhooks');
  process.exit(1);
}

const port = Number(values.port);
const state = randomBytes(16).toString('hex');
const manifest = {
  name: values.name,
  url: values.homepage,
  description: 'AI code reviews, CI failure analysis and one-click fixes, powered by Claude.',
  hook_attributes: { url: webhookUrl, active: true },
  redirect_url: `http://localhost:${port}/callback`,
  public: values.public,
  default_permissions: {
    contents: 'write',
    pull_requests: 'write',
    issues: 'write',
    checks: 'write',
    actions: 'write',
    statuses: 'read',
    metadata: 'read',
  },
  default_events: ['pull_request', 'pull_request_review_comment', 'issue_comment', 'workflow_run', 'check_run'],
};

const target = values.org
  ? `https://github.com/organizations/${encodeURIComponent(values.org)}/settings/apps/new?state=${state}`
  : `https://github.com/settings/apps/new?state=${state}`;

const escapeHtml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const page = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Create the ${escapeHtml(values.name)} GitHub App</title></head>
<body style="font-family: system-ui, sans-serif; max-width: 40rem; margin: 4rem auto; line-height: 1.5">
<h1>🦎 Create the ${escapeHtml(values.name)} GitHub App</h1>
<p>GitHub will ask you to confirm the app name and permissions, then send you back here.</p>
<form action="${escapeHtml(target)}" method="post">
<input type="hidden" name="manifest" value="${escapeHtml(JSON.stringify(manifest))}">
<button type="submit" style="font-size: 1.1rem; padding: .6rem 1.2rem">Create on GitHub</button>
</form>
</body></html>`;

interface Conversion {
  id: number;
  slug?: string;
  pem: string;
  webhook_secret: string | null;
  client_id: string;
  html_url: string;
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', `http://localhost:${port}`);
  if (url.pathname === '/') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(page);
    return;
  }
  if (url.pathname !== '/callback') {
    response.writeHead(404);
    response.end();
    return;
  }
  const code = url.searchParams.get('code');
  if (!code || url.searchParams.get('state') !== state) {
    response.writeHead(400);
    response.end('Invalid callback: missing code or state mismatch.');
    return;
  }

  try {
    const { data } = await new Octokit().request('POST /app-manifests/{code}/conversions', { code });
    const app = data as unknown as Conversion;
    const envPath = '.env';
    const current = existsSync(envPath) ? readFileSync(envPath, 'utf8') : readFileSync('.env.example', 'utf8');
    writeFileSync(
      envPath,
      upsertEnvContent(current, {
        GITHUB_APP_ID: String(app.id),
        GITHUB_PRIVATE_KEY: app.pem.trim().replace(/\r?\n/g, '\\n'),
        GITHUB_WEBHOOK_SECRET: app.webhook_secret ?? '',
      }),
    );
    const install = `https://github.com/apps/${app.slug ?? values.name.toLowerCase()}/installations/new`;
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(
      `<body style="font-family: system-ui, sans-serif; max-width: 40rem; margin: 4rem auto"><h1>✅ App created</h1><p>Credentials saved to <code>.env</code>. Next: <a href="${escapeHtml(install)}">install it on your repositories</a>.</p></body>`,
    );
    console.log(`\n✅ Created ${app.html_url}`);
    console.log('   GITHUB_APP_ID, GITHUB_PRIVATE_KEY and GITHUB_WEBHOOK_SECRET were written to .env');
    console.log(`   Install it on your repositories: ${install}\n`);
  } catch (error) {
    response.writeHead(500);
    response.end('Could not exchange the code with GitHub. Check the terminal.');
    console.error(error);
  } finally {
    setTimeout(() => server.close(), 500);
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`Open http://localhost:${port} in your browser to create the GitHub App.`);
});
