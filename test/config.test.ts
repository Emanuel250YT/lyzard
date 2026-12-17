import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { upsertEnvContent } from '@/config/env-file';
import { createPathFilter, matchesBranch, parseRepoConfig } from '@/config/repo-config';
import { upsertSummarySection } from '@/review/summary';
import { splitUnifiedDiff } from '@/local/git-diff';

describe('parseRepoConfig', () => {
  it('fills defaults for a missing file', () => {
    const { config, error } = parseRepoConfig(null);
    expect(error).toBeNull();
    expect(config.review.min_severity).toBe('minor');
    expect(config.review.block_on).toEqual(['critical']);
    expect(config.ci.autofix).toBe(false);
    expect(config.chat.allow).toBe('write');
  });

  it('merges partial files with defaults', () => {
    const { config } = parseRepoConfig('language: es\nreview:\n  max_findings: 5\nchecks:\n  - name: Changelog\n    instructions: Update it.\n');
    expect(config.language).toBe('es');
    expect(config.review.max_findings).toBe(5);
    expect(config.review.effort).toBe('auto');
    expect(config.review.model).toBe('auto');
    expect(config.routing.max_tier).toBe('deep');
    expect(config.checks).toHaveLength(1);
  });

  it('falls back to defaults and explains invalid files', () => {
    const { config, error } = parseRepoConfig('review:\n  max_findings: "lots"\n');
    expect(config.review.max_findings).toBe(15);
    expect(error).toContain('review.max_findings');
    expect(parseRepoConfig('review: [').error).not.toBeNull();
  });

  it('accepts the documented example file', () => {
    const { config, error } = parseRepoConfig(readFileSync('.lyzard.example.yml', 'utf8'));
    expect(error).toBeNull();
    expect(config.checks).toHaveLength(2);
  });

  it('filters ignored paths and branches', () => {
    const { config } = parseRepoConfig('review:\n  ignore_paths: ["docs/**"]\n  branches: ["main", "release/*"]\n');
    const keep = createPathFilter(config);
    expect(keep('src/app.ts')).toBe(true);
    expect(keep('docs/intro.md')).toBe(false);
    expect(keep('package-lock.json')).toBe(false);
    expect(keep('web/dist/app.js')).toBe(false);
    expect(matchesBranch(config, 'release/1.2')).toBe(true);
    expect(matchesBranch(config, 'dev')).toBe(false);
  });
});

describe('upsertSummarySection', () => {
  it('appends once and then replaces in place, keeping the author text', () => {
    const first = upsertSummarySection('Author text', 'v1');
    expect(first).toContain('Author text');
    const second = upsertSummarySection(`${first}\n\nMore author text`, 'v2 $& $1');
    expect(second).toContain('v2 $& $1');
    expect(second).not.toContain('v1');
    expect(second).toContain('More author text');
    expect(second.match(/lyzard:summary:start/g)).toHaveLength(1);
  });
});

describe('upsertEnvContent', () => {
  it('replaces existing keys and appends new ones', () => {
    const result = upsertEnvContent('A=1\nGITHUB_APP_ID=\n# comment\n', { GITHUB_APP_ID: '42', NEW: 'x' });
    expect(result).toBe('A=1\nGITHUB_APP_ID=42\n# comment\nNEW=x\n');
  });
});

describe('splitUnifiedDiff', () => {
  it('splits git diff output per file', () => {
    const diff = [
      'diff --git a/src/a.ts b/src/a.ts',
      'index 1..2 100644',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1 +1 @@',
      '-a',
      '+b',
      'diff --git a/old.ts b/new.ts',
      'similarity index 90%',
      'rename from old.ts',
      'rename to new.ts',
      'diff --git a/gone.ts b/gone.ts',
      'deleted file mode 100644',
      '--- a/gone.ts',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-x',
      '',
    ].join('\n');
    expect(splitUnifiedDiff(diff)).toEqual([
      { path: 'src/a.ts', previousPath: null, status: 'modified', patch: '@@ -1 +1 @@\n-a\n+b' },
      { path: 'new.ts', previousPath: 'old.ts', status: 'renamed', patch: null },
      { path: 'gone.ts', previousPath: null, status: 'removed', patch: '@@ -1 +0,0 @@\n-x' },
    ]);
  });
});
