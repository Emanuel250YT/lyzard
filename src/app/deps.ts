import type { JobQueue } from '@/core/queue';
import type { Logger } from '@/core/logger';
import type { DashboardContext } from '@/dashboard/store';
import type { RenderOptions } from '@/dashboard/render';
import type { RepoConfig } from '@/config/repo-config';
import type { Octokit, PrRef } from '@/github/types';
import type { SymbolCache } from '@/graph/cache';
import type { StateLedger } from '@/ledger/types';
import type { LlmClient } from '@/llm/client';
import type { ModelRouter } from '@/routing/model-router';

export interface AppDeps {
  llm: LlmClient;
  /** Picks the model and effort for each task and escalates when a result fails its checks. */
  router: ModelRouter;
  /** On-chain record of every dashboard state; null runs on the HMAC signature alone. */
  ledger: StateLedger | null;
  logger: Logger;
  queue: JobQueue;
  /** The GitHub App slug, e.g. "lyzard". */
  appSlug: string;
  /** Login GitHub shows for the app, e.g. "lyzard[bot]". */
  botLogin: string;
  /** Canonical mention shown in tips, e.g. "@lyzard". */
  mention: string;
  /** Names people can use to address the bot (without "@"). */
  mentionNames: string[];
  stateSecret: string;
  /** Parsed source files by blob SHA, for the code graph. */
  symbols: SymbolCache;
}

export interface PrJobContext {
  octokit: Octokit;
  pr: PrRef;
  deps: AppDeps;
}

export function dashboardContext(context: PrJobContext): DashboardContext {
  return {
    octokit: context.octokit,
    pr: context.pr,
    botLogin: context.deps.botLogin,
    secret: context.deps.stateSecret,
    ledger: context.deps.ledger,
    logger: context.deps.logger,
  };
}

/** Scope for routing memory: the repository, case-insensitive. */
export function repositoryScope(context: PrJobContext): string {
  return `${context.pr.owner}/${context.pr.repo}`.toLowerCase();
}

export function renderOptions(context: PrJobContext, config: RepoConfig, headSha: string): RenderOptions {
  return { language: config.language, mention: context.deps.mention, headSha };
}
