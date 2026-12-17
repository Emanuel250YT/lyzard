import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Logger } from '@/core/logger';
import { TIER_ORDER, type Tier, tierAbove, tierRank } from '@/llm/models';
import type { TaskKind } from '@/routing/router';

/** Outcomes kept per starting tier. */
const WINDOW = 10;
/** Escalations within the window that raise the starting tier. */
const RAISE_AFTER = 3;
/** How long a raised tier holds before the cheaper tier gets another chance. */
const RAISE_DAYS = 14;
const MAX_SCOPES = 1000;

interface ScopeStats {
  /** Per starting tier, most recent last: true = that tier had to escalate. */
  history: Partial<Record<Tier, boolean[]>>;
  raised: { tier: Tier; until: string } | null;
  updatedAt: string;
}

interface MemoryFile {
  version: 1;
  scopes: Record<string, ScopeStats>;
}

/**
 * Learns, per repository and task, which tier actually works. When the tier Lyzard starts with
 * keeps failing its checks and escalating, later tasks start one tier higher for a while; after
 * that the cheaper tier is tried again. Persisted as a small JSON file so restarts keep it.
 */
export class RoutingMemory {
  private readonly data: MemoryFile = { version: 1, scopes: {} };

  constructor(
    private readonly path: string | null,
    private readonly logger?: Logger,
  ) {
    if (!path) return;
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as MemoryFile;
      if (parsed.version === 1 && typeof parsed.scopes === 'object') this.data = parsed;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        logger?.warn({ err: error, path }, 'could not read the routing memory; starting empty');
      }
    }
  }

  /** The tier tasks of this kind should start at for this repository, or null for no floor. */
  floor(repository: string, task: TaskKind, now = new Date()): Tier | null {
    const raised = this.data.scopes[scopeKey(repository, task)]?.raised;
    return raised && new Date(raised.until) > now ? raised.tier : null;
  }

  /** Records whether the starting tier was enough (`escalated` = it was not). */
  record(repository: string, task: TaskKind, startTier: Tier, escalated: boolean, now = new Date()): void {
    const key = scopeKey(repository, task);
    const stats = this.data.scopes[key] ?? { history: {}, raised: null, updatedAt: now.toISOString() };
    if (stats.raised && new Date(stats.raised.until) <= now) stats.raised = null;

    const history = [...(stats.history[startTier] ?? []), escalated].slice(-WINDOW);
    stats.history[startTier] = history;
    const next = tierAbove(startTier);
    if (escalated && next && history.filter(Boolean).length >= RAISE_AFTER) {
      const tier = stats.raised && tierRank(stats.raised.tier) > tierRank(next) ? stats.raised.tier : next;
      stats.raised = { tier, until: new Date(now.getTime() + RAISE_DAYS * 86_400_000).toISOString() };
      stats.history[startTier] = [];
      this.logger?.info({ repository, task, from: startTier, to: tier }, 'routing: raising the starting tier');
    }
    stats.updatedAt = now.toISOString();
    this.data.scopes[key] = stats;
    this.prune();
    this.persist();
  }

  snapshot(): Record<string, { raised: Tier | null; escalations: Partial<Record<Tier, number>> }> {
    return Object.fromEntries(
      Object.entries(this.data.scopes).map(([key, stats]) => [
        key,
        {
          raised: stats.raised?.tier ?? null,
          escalations: Object.fromEntries(
            TIER_ORDER.filter((tier) => stats.history[tier]).map((tier) => [tier, stats.history[tier]!.filter(Boolean).length]),
          ),
        },
      ]),
    );
  }

  private prune(): void {
    const keys = Object.keys(this.data.scopes);
    if (keys.length <= MAX_SCOPES) return;
    keys
      .sort((a, b) => this.data.scopes[a]!.updatedAt.localeCompare(this.data.scopes[b]!.updatedAt))
      .slice(0, keys.length - MAX_SCOPES)
      .forEach((key) => delete this.data.scopes[key]);
  }

  private persist(): void {
    if (!this.path) return;
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      const temporary = `${this.path}.tmp`;
      writeFileSync(temporary, JSON.stringify(this.data));
      renameSync(temporary, this.path);
    } catch (error) {
      this.logger?.warn({ err: error, path: this.path }, 'could not save the routing memory');
    }
  }
}

function scopeKey(repository: string, task: TaskKind): string {
  return `${repository.toLowerCase()}|${task}`;
}
