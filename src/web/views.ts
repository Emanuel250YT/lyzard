import { SEVERITY_RANK, type Language, type Severity } from '@/i18n/messages';
import type { WebMessages, WebNotice } from '@/i18n/web';
import type { ProjectFinding } from '@/project/engine';
import type { ProjectReport } from '@/project/store';
import { INLINE_LOGO } from '@/web/assets';
import type { WebPull, WebRepo } from '@/web/github';
import { type SafeHtml, html, inlineMarkdown, markdown, raw } from '@/web/html';
import type { WebSession } from '@/web/session';

const SEVERITIES: Severity[] = ['critical', 'major', 'minor', 'nit'];

export interface PageContext {
  m: WebMessages;
  language: Language;
  session: WebSession | null;
  csrf: string | null;
  /** Path of the current page, without the query, for the notice's close link. */
  path: string;
  notice: WebNotice | null;
}

function noticeBlock(context: PageContext): SafeHtml {
  if (!context.notice) return html``;
  const warn = context.notice === 'no-write' || context.notice === 'sign-in-failed' || context.notice === 'not-found';
  return html`<div class="notice${warn ? ' warn' : ''}" role="status"><p>${context.m.notices[context.notice]}</p><a class="close" href="${context.path}" aria-label="Close">×</a></div>`;
}

/** GitHub avatars take a size parameter; only GitHub's avatar host is allowed by the CSP anyway. */
function avatar(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.searchParams.set('s', '64');
    return parsed.toString();
  } catch {
    return '';
  }
}

function layout(context: PageContext, title: string, body: SafeHtml, options: { refreshSeconds?: number } = {}): string {
  const { m, session } = context;
  const who = session
    ? html`<div class="who">
        <img src="${avatar(session.avatarUrl)}" alt="" width="26" height="26">
        <span class="login">${session.login}</span>
        <form method="post" action="/logout"><input type="hidden" name="_csrf" value="${context.csrf ?? ''}"><button class="link" type="submit">${m.signOut}</button></form>
      </div>`
    : html``;
  return `<!doctype html>${html`<html lang="${m.htmlLang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${options.refreshSeconds ? html`<meta http-equiv="refresh" content="${options.refreshSeconds}">` : ''}
<title>${title === 'Lyzard' ? title : `${title} · Lyzard`}</title>
<link rel="icon" href="/assets/lyzard.svg" type="image/svg+xml">
<link rel="stylesheet" href="/assets/lyzard.css">
</head>
<body>
<div class="page">
${session ? html`<header class="top"><a class="brand" href="/">${raw(INLINE_LOGO)}Lyzard</a>${who}</header>` : ''}
<main>
${noticeBlock(context)}
${body}
</main>
</div>
</body>
</html>`}`;
}

/** One scale per finding, most severe first. */
function scaleStrip(findings: Pick<ProjectFinding, 'severity'>[], variant = ''): SafeHtml {
  if (findings.length === 0) return html`<div class="scales clean ${variant}" aria-hidden="true"><span class="scale"></span></div>`;
  const sorted = [...findings].sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]);
  return html`<div class="scales ${variant}" aria-hidden="true">${sorted.map((finding) => html`<span class="scale ${finding.severity}"></span>`)}</div>`;
}

const formatDate = (iso: string, language: Language): string =>
  `${new Intl.DateTimeFormat(language === 'es' ? 'es-AR' : 'en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(new Date(iso))} UTC`;

const compact = (value: number, language: Language): string =>
  new Intl.NumberFormat(language === 'es' ? 'es-AR' : 'en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(value);

const usd = (value: number): string => `US$${value < 0.01 ? value.toFixed(4) : value.toFixed(2)}`;

const repoPath = (repo: Pick<WebRepo, 'owner' | 'name'>): string => `/r/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`;

export function signInPage(context: PageContext): string {
  const { m } = context;
  // A sample skin: the same scales that later show a review's findings.
  const sample: Severity[] = ['critical', 'major', 'major', 'minor', 'minor', 'minor', 'nit', 'nit', 'nit', 'nit'];
  return layout(
    context,
    'Lyzard',
    html`<section class="hero">
      ${scaleStrip(sample.map((severity) => ({ severity })))}
      <h1 class="wordmark">Lyzard</h1>
      <p class="lead">${m.tagline}</p>
      <a class="button primary" href="/login">${m.signIn}</a>
      <p class="note">${m.signInNote}</p>
    </section>`,
  );
}

export function repositoriesPage(context: PageContext, repos: WebRepo[], appSlug: string): string {
  const { m } = context;
  const install = `https://github.com/apps/${encodeURIComponent(appSlug)}/installations/new`;
  const body = html`<h1>${m.repositories}</h1>
    <p class="lead">${m.repositoriesIntro}</p>
    ${
      repos.length === 0
        ? html`<div class="empty"><p>${m.noRepositories}</p><a class="button primary" href="${install}">${m.installLyzard}</a></div>`
        : html`<ul class="rows">${repos.map(
            (repo) => html`<li>
              <div>
                <a class="name" href="${repoPath(repo)}">${repo.owner}/${repo.name}</a>
                ${repo.private ? html`<span class="tag">${m.privateRepo}</span>` : ''}
                ${repo.archived ? html`<span class="tag">${m.archivedRepo}</span>` : ''}
                ${repo.canWrite ? '' : html`<span class="tag">${m.readOnly}</span>`}
                ${repo.description ? html`<div class="meta">${repo.description}</div>` : ''}
              </div>
            </li>`,
          )}</ul>
          <p class="small muted"><a href="${install}">${m.manageInstallation}</a></p>`
    }`;
  return layout(context, m.repositories, body);
}

export interface RepositoryView {
  repo: WebRepo;
  branches: string[];
  pulls: WebPull[];
  reports: ProjectReport[];
  maxContextChars: number;
}

function reportRow(context: PageContext, repo: WebRepo, report: ProjectReport): SafeHtml {
  const { m, language } = context;
  const findings = report.result?.findings ?? [];
  const status =
    report.status === 'done' && report.result
      ? html`${m.risk[report.result.risk]}, ${m.findingsCount(findings.length)}`
      : html`${m.status[report.status]}`;
  return html`<li>
    <div>
      <a class="name" href="${repoPath(repo)}/reports/${report.id}">${report.branch}</a>
      <div class="meta">${formatDate(report.createdAt, language)}, ${status}</div>
    </div>
    ${report.status === 'done' ? scaleStrip(findings, 'mini') : ''}
  </li>`;
}

export function repositoryPage(context: PageContext, view: RepositoryView): string {
  const { m } = context;
  const { repo } = view;
  const csrf = html`<input type="hidden" name="_csrf" value="${context.csrf ?? ''}">`;
  const start = repo.canWrite
    ? html`<form class="start" method="post" action="${repoPath(repo)}/project">
        ${csrf}
        <label>${m.branch}
          <select name="branch">${view.branches.map((branch) => html`<option value="${branch}">${branch}</option>`)}</select>
        </label>
        <button class="primary" type="submit">${m.reviewProject}</button>
      </form>`
    : html`<p class="muted">${m.needsWrite}</p>`;

  const body = html`<div class="crumbs"><a href="/">${m.repositories}</a></div>
    <h1>${repo.owner}/${repo.name}</h1>
    ${repo.description ? html`<p class="lead">${repo.description}</p>` : ''}
    <p class="small"><a href="${repo.htmlUrl}">${m.openOnGitHub}</a></p>

    <h2>${m.projectReview}</h2>
    <p>${m.projectIntro(compact(view.maxContextChars, context.language))}</p>
    ${start}
    <h3>${m.pastReports}</h3>
    ${view.reports.length === 0 ? html`<div class="empty">${m.noReports}</div>` : html`<ul class="rows">${view.reports.map((report) => reportRow(context, repo, report))}</ul>`}

    <h2>${m.pullRequests}</h2>
    ${
      view.pulls.length === 0
        ? html`<div class="empty">${m.noPullRequests}</div>`
        : html`<ul class="rows">${view.pulls.map(
            (pull) => html`<li>
              <div>
                <a class="name" href="${pull.htmlUrl}">#${pull.number} ${pull.title}</a>
                ${pull.draft ? html`<span class="tag">${m.draft}</span>` : ''}
                <div class="meta">${m.by(pull.author)}, <span class="path">${pull.headRef}</span></div>
              </div>
              ${
                repo.canWrite
                  ? html`<form method="post" action="${repoPath(repo)}/pulls/${pull.number}/review">${csrf}<button class="quiet" type="submit">${m.reviewPull}</button></form>`
                  : ''
              }
            </li>`,
          )}</ul>`
    }`;
  return layout(context, `${repo.owner}/${repo.name}`, body);
}

export type AnchorCheck = 'verified' | 'mismatch' | 'unrecorded' | null;

function progressText(m: WebMessages, report: ProjectReport): string {
  const progress = report.progress;
  if (!progress || report.status === 'queued') return m.status.queued;
  if (progress.step === 'part') return m.progress.part(progress.part, progress.parts);
  return m.progress[progress.step];
}

function findingBlock(context: PageContext, repo: WebRepo, report: ProjectReport, finding: ProjectFinding): SafeHtml {
  const { m } = context;
  const blob = `${repo.htmlUrl}/blob/${report.sha ?? report.branch}/${finding.path.split('/').map(encodeURIComponent).join('/')}#L${finding.startLine}${finding.endLine > finding.startLine ? `-L${finding.endLine}` : ''}`;
  return html`<article class="finding">
    <h4><span class="dot ${finding.severity}" title="${m.severity[finding.severity]}"></span><span>${inlineMarkdown(finding.title)}</span></h4>
    <p class="where"><a href="${blob}">${finding.path}</a>, ${m.lines(finding.startLine, finding.endLine)}, ${m.category[finding.category]}</p>
    ${markdown(finding.explanation)}
    ${finding.recommendation ? html`<div class="advice"><p><strong>${m.recommendation}.</strong> ${inlineMarkdown(finding.recommendation)}</p></div>` : ''}
  </article>`;
}

export function reportPage(context: PageContext, repo: WebRepo, report: ProjectReport, anchor: AnchorCheck): string {
  const { m, language } = context;
  const sha = report.sha ? report.sha.slice(0, 7) : null;
  const header = html`<div class="crumbs"><a href="/">${m.repositories}</a> / <a href="${repoPath(repo)}">${repo.owner}/${repo.name}</a></div>
    <h1>${m.reportTitle}</h1>
    <p class="muted">${m.reportMeta(report.branch, sha, formatDate(report.createdAt, language), report.requestedBy)}</p>`;

  if (report.status === 'queued' || report.status === 'running') {
    const placeholders = Array.from({ length: 8 }, () => html`<span class="scale"></span>`);
    const body = html`${header}
      <div class="scales pending" aria-hidden="true">${placeholders}</div>
      <p class="risk" role="status">${progressText(m, report)}</p>
      <p class="muted small">${m.waiting}</p>`;
    return layout(context, m.reportTitle, body, { refreshSeconds: 6 });
  }

  if (report.status === 'failed' || !report.result) {
    const retry = repo.canWrite
      ? html`<form class="start" method="post" action="${repoPath(repo)}/project">
          <input type="hidden" name="_csrf" value="${context.csrf ?? ''}">
          <input type="hidden" name="branch" value="${report.branch}">
          <button class="primary" type="submit">${m.tryAgain}</button>
        </form>`
      : '';
    const body = html`${header}
      <div class="notice warn"><p>${m.failed} ${report.error ?? ''}</p></div>
      ${retry}
      <p class="small"><a href="${repoPath(repo)}">${m.backToRepository}</a></p>`;
    return layout(context, m.reportTitle, body);
  }

  const result = report.result;
  const counts = SEVERITIES.map((severity) => ({ severity, count: result.findings.filter((finding) => finding.severity === severity).length })).filter(
    (entry) => entry.count > 0,
  );
  const groups = SEVERITIES.map((severity) => ({ severity, findings: result.findings.filter((finding) => finding.severity === severity) })).filter(
    (group) => group.findings.length > 0,
  );
  const facts: SafeHtml[] = [];
  if (report.coverage) {
    const { filesRead, filesTotal, charsRead, charsTotal } = report.coverage;
    facts.push(html`<p>${m.coverage(filesRead, filesTotal, compact(charsRead, language), compact(charsTotal, language))}</p>`);
  }
  if (report.usage) facts.push(html`<p>${m.cost(report.usage.model, usd(report.usage.costUsd))}</p>`);
  if (anchor === 'verified' && report.anchor) {
    facts.push(
      html`<p>${m.anchor.verified(report.anchor.network, report.anchor.seq)}${report.anchor.txUrl ? html` <a href="${report.anchor.txUrl}">${m.anchor.transaction}</a>` : ''}</p>`,
    );
  } else if (anchor === 'mismatch') {
    facts.push(html`<p><strong>${m.anchor.mismatch}</strong></p>`);
  } else if (anchor === 'unrecorded') {
    facts.push(html`<p>${m.anchor.unrecorded}</p>`);
  }

  const body = html`${header}
    ${scaleStrip(result.findings)}
    ${
      counts.length > 0
        ? html`<div class="legend">${counts.map((entry) => html`<span><i class="dot ${entry.severity}"></i>${entry.count} ${m.severity[entry.severity].toLowerCase()}</span>`)}</div>`
        : ''
    }
    <p class="risk">${m.risk[result.risk]}, ${m.findingsCount(result.findings.length)}</p>
    ${markdown(result.summary)}

    ${result.recommendations.length > 0 ? html`<h2>${m.recommendations}</h2><ol class="recs">${result.recommendations.map((item) => html`<li>${inlineMarkdown(item)}</li>`)}</ol>` : ''}

    <h2>${m.findings}</h2>
    ${
      groups.length === 0
        ? html`<p class="muted">${m.noFindings}</p>`
        : groups.map(
            (group) => html`<h3>${m.severity[group.severity]} (${group.findings.length})</h3>${group.findings.map((finding) => findingBlock(context, repo, report, finding))}`,
          )
    }

    <h2>${m.architecture}</h2>
    ${markdown(result.architecture)}
    ${result.strengths.length > 0 ? html`<h2>${m.strengths}</h2><ul>${result.strengths.map((item) => html`<li>${inlineMarkdown(item)}</li>`)}</ul>` : ''}

    <div class="facts">${facts}</div>`;
  return layout(context, m.reportTitle, body);
}

export function messagePage(context: PageContext, title: string, message: string): string {
  return layout(context, title, html`<h1>${title}</h1><p class="lead">${message}</p><p><a href="/">Lyzard</a></p>`);
}
