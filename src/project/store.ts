import { createHash, createHmac, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AnchorInfo } from '@/dashboard/render';
import type { Language } from '@/i18n/messages';
import type { LedgerEntry } from '@/ledger/types';
import type { Usage } from '@/llm/client';
import type { ProjectResult, ProjectStage } from '@/project/engine';

export type ProjectStatus = 'queued' | 'running' | 'done' | 'failed';

export type ProjectStep = 'collecting' | ProjectStage | 'recording';

export interface ProjectReport {
  id: string;
  owner: string;
  repo: string;
  branch: string;
  /** Commit reviewed; null until Lyzard resolves the branch. */
  sha: string | null;
  requestedBy: string;
  language: Language;
  status: ProjectStatus;
  progress: { step: ProjectStep; part: number; parts: number } | null;
  createdAt: string;
  finishedAt: string | null;
  error: string | null;
  coverage: { filesRead: number; filesTotal: number; charsRead: number; charsTotal: number } | null;
  result: ProjectResult | null;
  usage: Usage | null;
  anchor: AnchorInfo | null;
}

/** Reports kept per repository; older ones are deleted. */
const KEEP_PER_REPO = 30;
const ID_PATTERN = /^\d{17}-[0-9a-f]{6}$/;

const safeSegment = (text: string): string => text.toLowerCase().replace(/[^a-z0-9._-]/g, '_');

let lastStamp = 0;

/**
 * Ids sort in creation order: a millisecond timestamp (bumped when two reports start in the same
 * millisecond) and a random suffix that keeps them unguessable.
 */
function newId(now: Date): string {
  lastStamp = Math.max(now.getTime(), lastStamp + 1);
  const stamp = new Date(lastStamp).toISOString().replace(/[-:T.Z]/g, '');
  return `${stamp}-${randomBytes(3).toString('hex')}`;
}

/** JSON with sorted keys, so the same report always hashes the same way. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** SHA-256 of what the report says: the repository, commit and result. Recorded on the ledger. */
export function reportDigest(report: ProjectReport): string {
  const subject = { owner: report.owner.toLowerCase(), repo: report.repo.toLowerCase(), branch: report.branch, sha: report.sha, result: report.result };
  return createHash('sha256').update(canonicalJson(subject), 'utf8').digest('hex');
}

/** 32-byte ledger key of one report; an HMAC so the ledger does not reveal repository names. */
export function reportLedgerKey(report: Pick<ProjectReport, 'owner' | 'repo' | 'id'>, secret: string): Buffer {
  const id = `lyzard:project:${report.owner.toLowerCase()}/${report.repo.toLowerCase()}@${report.id}`;
  return createHmac('sha256', secret).update(id).digest();
}

const RISK_CODES = { low: 1, medium: 2, high: 3 } as const;

export function reportLedgerEntry(report: ProjectReport): LedgerEntry {
  return {
    digest: reportDigest(report),
    head: report.sha && /^[0-9a-f]{40}$/.test(report.sha) ? report.sha : '0'.repeat(40),
    verdict: report.result ? RISK_CODES[report.result.risk] : 0,
    openFindings: report.result?.findings.length ?? 0,
  };
}

/** Project reviews on disk: one JSON file per report under `<data>/projects/<owner>/<repo>/`. */
export class ProjectStore {
  constructor(private readonly root: string) {}

  private dir(owner: string, repo: string): string {
    return join(this.root, safeSegment(owner), safeSegment(repo));
  }

  create(fields: Pick<ProjectReport, 'owner' | 'repo' | 'branch' | 'requestedBy' | 'language'>, now = new Date()): ProjectReport {
    const report: ProjectReport = {
      ...fields,
      id: newId(now),
      sha: null,
      status: 'queued',
      progress: null,
      createdAt: now.toISOString(),
      finishedAt: null,
      error: null,
      coverage: null,
      result: null,
      usage: null,
      anchor: null,
    };
    this.save(report);
    this.prune(fields.owner, fields.repo);
    return report;
  }

  save(report: ProjectReport): void {
    const dir = this.dir(report.owner, report.repo);
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `${report.id}.json`);
    writeFileSync(`${path}.tmp`, JSON.stringify(report));
    renameSync(`${path}.tmp`, path);
  }

  get(owner: string, repo: string, id: string): ProjectReport | null {
    if (!ID_PATTERN.test(id)) return null;
    const path = join(this.dir(owner, repo), `${id}.json`);
    if (!existsSync(path)) return null;
    return JSON.parse(readFileSync(path, 'utf8')) as ProjectReport;
  }

  /** Newest first. */
  list(owner: string, repo: string, limit = KEEP_PER_REPO): ProjectReport[] {
    const dir = this.dir(owner, repo);
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((name) => name.endsWith('.json') && ID_PATTERN.test(name.slice(0, -5)))
      .sort()
      .reverse()
      .slice(0, limit)
      .flatMap((name) => {
        const report = this.get(owner, repo, name.slice(0, -5));
        return report ? [report] : [];
      });
  }

  /** A report that is queued or running for this repository, if any. */
  active(owner: string, repo: string): ProjectReport | null {
    return this.list(owner, repo).find((report) => report.status === 'queued' || report.status === 'running') ?? null;
  }

  /** After a restart, reports that were in progress will never finish: mark them as failed. */
  failInterrupted(message: string): number {
    if (!existsSync(this.root)) return 0;
    let count = 0;
    for (const owner of readdirSync(this.root, { withFileTypes: true })) {
      if (!owner.isDirectory()) continue;
      for (const repo of readdirSync(join(this.root, owner.name), { withFileTypes: true })) {
        if (!repo.isDirectory()) continue;
        for (const report of this.list(owner.name, repo.name)) {
          if (report.status !== 'queued' && report.status !== 'running') continue;
          this.save({ ...report, status: 'failed', progress: null, error: message, finishedAt: new Date().toISOString() });
          count += 1;
        }
      }
    }
    return count;
  }

  private prune(owner: string, repo: string): void {
    const dir = this.dir(owner, repo);
    const names = readdirSync(dir).filter((name) => name.endsWith('.json')).sort().reverse();
    for (const name of names.slice(KEEP_PER_REPO)) rmSync(join(dir, name), { force: true });
  }
}
