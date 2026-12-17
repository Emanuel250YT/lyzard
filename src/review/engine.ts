import { createHash } from 'node:crypto';
import type { RepoConfig } from '@/config/repo-config';
import { containsSecret, defuseTags, promptAttribute, restoreAttribute, restoreTags } from '@/core/text';
import type { CheckResult, StoredFinding } from '@/dashboard/state';
import { isRangeCommentable } from '@/diff/patch';
import type { ContextDoc } from '@/github/repo-context';
import { LANGUAGE_NAMES, type Language, type Severity, type Verdict, atLeast, SEVERITY_RANK } from '@/i18n/messages';
import type { LlmClient, ModelChoice, Usage } from '@/llm/client';
import { REVIEW_SYSTEM_PROMPT } from '@/llm/prompts';
import { type PreparedContext, type SourceFile, prepareDiffContext } from '@/review/context';
import { type ReviewOutput, ReviewOutputSchema } from '@/review/schema';

export interface ReviewInput {
  title: string;
  description: string;
  author: string;
  baseRef: string;
  headRef: string;
  headSha: string;
  files: SourceFile[];
  rules: ContextDoc[];
  docs: ContextDoc[];
  checks: RepoConfig['checks'];
  previousFindings: StoredFinding[];
  language: Language;
  maxFindings: number;
  minSeverity: Severity;
  maxContextChars: number;
}

export interface ReviewResult {
  summary: string;
  walkthrough: Array<{ path: string; change: string }>;
  findings: StoredFinding[];
  /** Ids of previous open findings that are gone. */
  resolvedIds: string[];
  checks: CheckResult[];
  verdict: Verdict;
  omittedFiles: string[];
  /** Findings Claude reported, and how many of them pointed at files it was not shown. */
  proposedFindings: number;
  strayFindings: number;
  usage: Usage;
}

const MAX_FIX_CHARS = 6_000;

function docsSection(tag: string, docs: ContextDoc[]): string {
  if (docs.length === 0) return '';
  return `<${tag}>\n${docs.map((doc) => `<doc path="${promptAttribute(doc.path)}">\n${defuseTags(doc.content)}\n</doc>`).join('\n')}\n</${tag}>`;
}

export function buildReviewPrompt(input: ReviewInput, context: PreparedContext): string {
  const checks =
    input.checks.length === 0
      ? ''
      : `<custom_checks>\n${input.checks.map((check) => `<check name="${check.name}">\n${check.instructions}\n</check>`).join('\n')}\n</custom_checks>`;
  const previous = input.previousFindings.filter((finding) => finding.status === 'open');
  const previousSection =
    previous.length === 0
      ? ''
      : `<previous_findings>\n${previous
          .map(
            (finding) =>
              `- id=${finding.id} ${finding.severity} ${promptAttribute(finding.path)}:${finding.startLine}-${finding.endLine} ${defuseTags(finding.title)}`,
          )
          .join('\n')}\n</previous_findings>`;

  return [
    `<task>
Review this pull request (${promptAttribute(input.headRef)} → ${promptAttribute(input.baseRef)}). Report at most ${input.maxFindings} findings, only with severity ${input.minSeverity} or higher, most severe first.
Write all human-readable text in ${LANGUAGE_NAMES[input.language]}.
</task>`,
    docsSection('repository_rules', input.rules),
    docsSection('repository_docs', input.docs),
    checks,
    previousSection,
    `<pull_request>\n<title>${defuseTags(input.title)}</title>\n<author>${defuseTags(input.author)}</author>\n<description>\n${defuseTags(input.description || '(empty)')}\n</description>\n</pull_request>`,
    context.text,
  ]
    .filter((section) => section !== '')
    .join('\n\n');
}

function findingId(path: string, title: string, line: number, headSha: string): string {
  return createHash('sha1').update(`${path}\n${title}\n${line}\n${headSha}`).digest('hex').slice(0, 8);
}

/** Text of lines start..end of the new file, from the full content or, failing that, the diff. */
function originalLines(context: PreparedContext, path: string, start: number, end: number): string | null {
  const content = context.contents.get(path);
  if (content !== undefined) {
    const lines = content.replace(/\r\n/g, '\n').split('\n');
    if (end > lines.length) return null;
    return lines.slice(start - 1, end).join('\n');
  }
  const parsed = context.parsed.get(path);
  if (!parsed) return null;
  const lines: string[] = [];
  for (let line = start; line <= end; line += 1) {
    const text = parsed.newLines.get(line);
    if (text === undefined) return null;
    lines.push(text);
  }
  return lines.join('\n');
}

export function verdictFor(findings: StoredFinding[]): Verdict {
  const open = findings.filter((finding) => finding.status === 'open');
  if (open.some((finding) => SEVERITY_RANK[finding.severity] >= SEVERITY_RANK.major)) return 'request_changes';
  return open.length > 0 ? 'comment' : 'approve';
}

/** Validates Claude's output against what it was shown and turns it into stored findings. */
export function normalizeReview(
  output: ReviewOutput,
  input: ReviewInput,
  context: PreparedContext,
): Omit<ReviewResult, 'usage' | 'omittedFiles'> {
  const previousById = new Map(input.previousFindings.map((finding) => [finding.id, finding]));
  const usedIds = new Set<string>();
  const findings: StoredFinding[] = [];
  let strayFindings = 0;

  for (const returned of output.findings) {
    const raw = { ...returned, path: restoreAttribute(returned.path) };
    if (!context.included.has(raw.path)) {
      strayFindings += 1;
      continue;
    }
    if (!atLeast(raw.severity, input.minSeverity)) continue;
    const first = Math.trunc(raw.start_line);
    const last = Math.trunc(raw.end_line);
    const startLine = Math.max(1, Math.min(first, last));
    const endLine = Math.max(startLine, first, last);
    const parsed = context.parsed.get(raw.path)!;

    const previous = raw.previous_id ? previousById.get(raw.previous_id) : undefined;
    let id = previous?.id ?? findingId(raw.path, raw.title, startLine, input.headSha);
    if (usedIds.has(id)) id = findingId(raw.path, `${raw.title}#${findings.length}`, startLine, input.headSha);
    usedIds.add(id);

    let fix: StoredFinding['fix'] = null;
    if (raw.fix && raw.fix.replacement.length <= MAX_FIX_CHARS) {
      const original = originalLines(context, raw.path, startLine, endLine);
      const replacement = restoreTags(raw.fix.replacement);
      if (original !== null && original !== replacement && !containsSecret(replacement)) {
        fix = { original, replacement, description: raw.fix.description };
      }
    }

    findings.push({
      id,
      path: raw.path,
      startLine,
      endLine,
      severity: raw.severity,
      category: raw.category,
      title: raw.title,
      explanation: raw.explanation,
      fix,
      inDiff: isRangeCommentable(parsed, startLine, endLine),
      inlineCommentId: previous?.inlineCommentId ?? null,
      status: 'open',
      appliedSha: null,
    });
  }

  findings.sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]);
  const kept = findings.slice(0, input.maxFindings);
  const keptIds = new Set(kept.map((finding) => finding.id));
  const resolvedIds = input.previousFindings
    .filter((finding) => finding.status === 'open' && !keptIds.has(finding.id))
    .map((finding) => finding.id);

  const outputChecks = new Map(output.checks.map((check) => [check.name.trim().toLowerCase(), check]));
  const checks: CheckResult[] = input.checks.map((check) => {
    const result = outputChecks.get(check.name.trim().toLowerCase());
    return { name: check.name, status: result?.status ?? 'not_applicable', details: result?.details ?? '' };
  });

  return {
    summary: output.summary,
    walkthrough: output.walkthrough
      .map((entry) => ({ ...entry, path: restoreAttribute(entry.path) }))
      .filter((entry) => input.files.some((file) => file.path === entry.path))
      .slice(0, 25),
    findings: kept,
    resolvedIds,
    checks,
    verdict: verdictFor(kept),
    proposedFindings: output.findings.length,
    strayFindings,
  };
}

/**
 * A review whose findings mostly point at files Claude was not shown is a sign the model lost track
 * of the diff; the router retries it on a stronger model.
 */
export function reviewQualityProblem(result: Pick<ReviewResult, 'proposedFindings' | 'strayFindings'>): string | null {
  if (result.proposedFindings >= 3 && result.strayFindings * 2 > result.proposedFindings) {
    return `${result.strayFindings} of ${result.proposedFindings} findings point at files outside the diff`;
  }
  return null;
}

export async function runReview(llm: LlmClient, input: ReviewInput, choice: ModelChoice): Promise<ReviewResult> {
  const context = prepareDiffContext(input.files, input.maxContextChars);
  const { data, usage } = await llm.structured({
    label: 'review',
    model: choice.model,
    schema: ReviewOutputSchema,
    system: REVIEW_SYSTEM_PROMPT,
    prompt: buildReviewPrompt(input, context),
    effort: choice.effort,
  });
  return { ...normalizeReview(data, input, context), omittedFiles: context.omitted, usage };
}
