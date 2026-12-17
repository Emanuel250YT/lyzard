import { createServer } from 'node:http';
import { join } from 'node:path';
import { createNodeMiddleware } from '@octokit/webhooks';
import { App } from 'octokit';
import type { AppDeps } from '@/app/deps';
import { registerHandlers } from '@/app/handlers';
import { type ServerEnv, loadDotEnv, loadServerEnv } from '@/config/env';
import { SpendBudget } from '@/core/budget';
import { createLogger } from '@/core/logger';
import { JobQueue } from '@/core/queue';
import { StellarStateLedger } from '@/ledger/stellar';
import { ensureReviewLabels } from '@/jobs/request';
import { createLlmClient } from '@/llm/client';
import { RoutingMemory } from '@/routing/memory';
import { ModelRouter } from '@/routing/model-router';

loadDotEnv();
let env: ServerEnv;
try {
  env = loadServerEnv();
} catch (error) {
  console.error(`Lyzard cannot start: ${(error as Error).message}`);
  process.exit(1);
}
const logger = createLogger(env.LOG_LEVEL);

const ledger = env.stellar ? new StellarStateLedger({ ...env.stellar, logger }) : null;
if (ledger) {
  try {
    await ledger.verifyWriter();
  } catch (error) {
    console.error(`Lyzard cannot start: ${(error as Error).message}`);
    process.exit(1);
  }
} else {
  logger.warn('LYZARD_LEDGER=none: dashboard states are protected by their signature only');
}

const app = new App({
  appId: env.GITHUB_APP_ID,
  privateKey: env.privateKey,
  webhooks: { secret: env.GITHUB_WEBHOOK_SECRET },
});

const { data: appInfo } = await app.octokit.request('GET /app');
const appSlug = appInfo?.slug ?? 'lyzard';

const budget = new SpendBudget(env.LYZARD_DAILY_BUDGET_USD);

const deps: AppDeps = {
  llm: createLlmClient({ apiKey: env.ANTHROPIC_API_KEY, budget, logger }),
  router: new ModelRouter(
    { pinnedModel: env.pinnedModel, models: env.tierModels },
    new RoutingMemory(join(env.LYZARD_DATA_DIR, 'routing.json'), logger),
    budget,
    logger,
  ),
  ledger,
  logger,
  queue: new JobQueue(env.LYZARD_CONCURRENCY, (error, key) => logger.error({ err: error, pr: key }, 'job failed')),
  appSlug,
  botLogin: `${appSlug}[bot]`,
  mention: `@${appSlug}`,
  mentionNames: [...new Set([appSlug, 'lyzard'])],
  stateSecret: env.stateSecret,
};

registerHandlers(app, deps);
// Webhooks only: the App-level middleware would also mount OAuth routes, which need a client secret.
const webhooks = createNodeMiddleware(app.webhooks, { path: '/api/github/webhooks' });

const server = createServer((request, response) => {
  if (request.method === 'GET' && (request.url === '/healthz' || request.url === '/')) {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({
        ok: true,
        app: appSlug,
        model: deps.router.mode,
        ledger: env.stellar ? { network: env.stellar.network, contract: env.stellar.contractId } : null,
        spentTodayUsd: Number(budget.spentToday.toFixed(4)),
        pendingJobs: deps.queue.size,
      }),
    );
    return;
  }
  void webhooks(request, response).then((handled) => {
    if (!handled && !response.headersSent) {
      response.writeHead(404);
      response.end();
    }
  });
});

server.listen(env.PORT, () => {
  logger.info(
    { port: env.PORT, app: appSlug, model: deps.router.mode, tiers: env.tierModels, ledger: env.stellar?.network ?? 'none' },
    'Lyzard is listening on /api/github/webhooks',
  );
  void ensureReviewLabels(app, logger).catch((error: unknown) => logger.warn({ err: error }, 'review label sweep failed'));
});

async function shutdown(signal: string): Promise<void> {
  logger.info({ signal, pendingJobs: deps.queue.size }, 'shutting down, finishing running jobs');
  server.close();
  await Promise.race([deps.queue.onIdle(), new Promise((resolve) => setTimeout(resolve, 120_000))]);
  process.exit(0);
}
process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));
