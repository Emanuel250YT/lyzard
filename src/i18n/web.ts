import type { Language, Severity } from '@/i18n/messages';
import type { ProjectCategory, ProjectRisk } from '@/project/engine';
import type { ProjectStatus } from '@/project/store';

/** Notices shown after an action; the URL carries the key, never free text. */
export type WebNotice = 'review-started' | 'project-running' | 'no-write' | 'signed-out' | 'sign-in-failed' | 'not-found';

export interface WebMessages {
  htmlLang: string;
  tagline: string;
  signIn: string;
  signInNote: string;
  signOut: string;
  repositories: string;
  repositoriesIntro: string;
  noRepositories: string;
  installLyzard: string;
  manageInstallation: string;
  privateRepo: string;
  archivedRepo: string;
  readOnly: string;
  projectReview: string;
  projectIntro: (budgetChars: string) => string;
  branch: string;
  reviewProject: string;
  needsWrite: string;
  pastReports: string;
  noReports: string;
  pullRequests: string;
  noPullRequests: string;
  draft: string;
  reviewPull: string;
  openOnGitHub: string;
  by: (login: string) => string;
  status: Record<ProjectStatus, string>;
  progress: { collecting: string; single: string; part: (part: number, parts: number) => string; synthesis: string; recording: string };
  waiting: string;
  reportTitle: string;
  reportMeta: (branch: string, sha: string | null, date: string, login: string) => string;
  risk: Record<ProjectRisk, string>;
  findingsCount: (count: number) => string;
  architecture: string;
  strengths: string;
  findings: string;
  noFindings: string;
  recommendations: string;
  recommendation: string;
  severity: Record<Severity, string>;
  category: Record<ProjectCategory, string>;
  lines: (start: number, end: number) => string;
  coverage: (filesRead: number, filesTotal: number, charsRead: string, charsTotal: string) => string;
  cost: (model: string, cost: string) => string;
  anchor: { verified: (network: string, seq: number) => string; mismatch: string; unrecorded: string; transaction: string };
  failed: string;
  tryAgain: string;
  backToRepository: string;
  notices: Record<WebNotice, string>;
  notFound: string;
  serverError: string;
  forbidden: string;
}

const en: WebMessages = {
  htmlLang: 'en',
  tagline: 'Claude reviews your pull requests and whole projects, on the repositories where Lyzard is installed.',
  signIn: 'Sign in with GitHub',
  signInNote: 'Lyzard only sees repositories where its GitHub App is installed, and only the ones you can already open.',
  signOut: 'Sign out',
  repositories: 'Repositories',
  repositoriesIntro: 'Repositories where Lyzard is installed and you have access.',
  noRepositories: 'Lyzard is not installed on any repository you can open yet.',
  installLyzard: 'Install Lyzard on a repository',
  manageInstallation: 'Add or remove repositories',
  privateRepo: 'private',
  archivedRepo: 'archived',
  readOnly: 'read only',
  projectReview: 'Project review',
  projectIntro: (budget) =>
    `Lyzard reads the most important files of a branch (up to ${budget} characters) and writes a report on security, bugs, architecture and maintenance. It takes a few minutes.`,
  branch: 'Branch',
  reviewProject: 'Review the project',
  needsWrite: 'You need write access to this repository to start a review.',
  pastReports: 'Reports',
  noReports: 'No project reviews yet.',
  pullRequests: 'Open pull requests',
  noPullRequests: 'No open pull requests.',
  draft: 'draft',
  reviewPull: 'Review',
  openOnGitHub: 'Open on GitHub',
  by: (login) => `by ${login}`,
  status: { queued: 'Waiting to start', running: 'In progress', done: 'Done', failed: 'Failed' },
  progress: {
    collecting: 'Reading the files of the branch…',
    single: 'Reviewing the project…',
    part: (part, parts) => `Reviewing part ${part} of ${parts}…`,
    synthesis: 'Writing the final report…',
    recording: 'Recording the report on Stellar…',
  },
  waiting: 'This page refreshes on its own.',
  reportTitle: 'Project review',
  reportMeta: (branch, sha, date, login) => `${branch}${sha ? ` at ${sha}` : ''}, ${date}, requested by ${login}`,
  risk: { low: 'Low overall risk', medium: 'Medium overall risk', high: 'High overall risk' },
  findingsCount: (count) => (count === 1 ? '1 finding' : `${count} findings`),
  architecture: 'Architecture',
  strengths: 'Strengths',
  findings: 'Findings',
  noFindings: 'Lyzard found nothing worth reporting.',
  recommendations: 'What to do first',
  recommendation: 'Recommendation',
  severity: { critical: 'Critical', major: 'Major', minor: 'Minor', nit: 'Nit' },
  category: {
    security: 'security',
    bug: 'bug',
    reliability: 'reliability',
    performance: 'performance',
    architecture: 'architecture',
    maintainability: 'maintainability',
    testing: 'testing',
    documentation: 'documentation',
    configuration: 'configuration',
    dependencies: 'dependencies',
  },
  lines: (start, end) => (start === end ? `line ${start}` : `lines ${start}–${end}`),
  coverage: (read, total, chars, charsTotal) => `Read ${read} of ${total} files (${chars} of ${charsTotal} characters).`,
  cost: (model, cost) => `Reviewed with ${model}, about ${cost}.`,
  anchor: {
    verified: (network, seq) => `Recorded on Stellar ${network} (record #${seq}); this report matches the record.`,
    mismatch: 'This report does not match its record on Stellar: it was changed after Lyzard wrote it.',
    unrecorded: 'This report is not recorded on Stellar.',
    transaction: 'transaction',
  },
  failed: 'The review could not finish.',
  tryAgain: 'Try again',
  backToRepository: 'Back to the repository',
  notices: {
    'review-started': 'Lyzard is reviewing the pull request. The result appears on the pull request in a few minutes.',
    'project-running': 'A project review is already running for this repository.',
    'no-write': 'You need write access to this repository for that.',
    'signed-out': 'You signed out.',
    'sign-in-failed': 'GitHub did not complete the sign in. Try again.',
    'not-found': 'That repository is not available to you.',
  },
  notFound: 'There is nothing here.',
  serverError: 'Something went wrong on Lyzard’s side. Try again in a moment.',
  forbidden: 'This request could not be verified. Reload the page and try again.',
};

const es: WebMessages = {
  htmlLang: 'es',
  tagline: 'Claude revisa tus pull requests y proyectos completos, en los repositorios donde está instalado Lyzard.',
  signIn: 'Entrar con GitHub',
  signInNote: 'Lyzard solo ve los repositorios donde está instalada su GitHub App, y solo los que ya podés abrir.',
  signOut: 'Salir',
  repositories: 'Repositorios',
  repositoriesIntro: 'Repositorios donde está instalado Lyzard y tenés acceso.',
  noRepositories: 'Lyzard todavía no está instalado en ningún repositorio que puedas abrir.',
  installLyzard: 'Instalar Lyzard en un repositorio',
  manageInstallation: 'Agregar o quitar repositorios',
  privateRepo: 'privado',
  archivedRepo: 'archivado',
  readOnly: 'solo lectura',
  projectReview: 'Revisión del proyecto',
  projectIntro: (budget) =>
    `Lyzard lee los archivos más importantes de una rama (hasta ${budget} caracteres) y escribe un informe de seguridad, bugs, arquitectura y mantenimiento. Tarda unos minutos.`,
  branch: 'Rama',
  reviewProject: 'Revisar el proyecto',
  needsWrite: 'Necesitás permiso de escritura en este repositorio para empezar una revisión.',
  pastReports: 'Informes',
  noReports: 'Todavía no hay revisiones del proyecto.',
  pullRequests: 'Pull requests abiertos',
  noPullRequests: 'No hay pull requests abiertos.',
  draft: 'borrador',
  reviewPull: 'Revisar',
  openOnGitHub: 'Abrir en GitHub',
  by: (login) => `de ${login}`,
  status: { queued: 'Por empezar', running: 'En curso', done: 'Listo', failed: 'Falló' },
  progress: {
    collecting: 'Leyendo los archivos de la rama…',
    single: 'Revisando el proyecto…',
    part: (part, parts) => `Revisando la parte ${part} de ${parts}…`,
    synthesis: 'Escribiendo el informe final…',
    recording: 'Registrando el informe en Stellar…',
  },
  waiting: 'Esta página se actualiza sola.',
  reportTitle: 'Revisión del proyecto',
  reportMeta: (branch, sha, date, login) => `${branch}${sha ? ` en ${sha}` : ''}, ${date}, pedida por ${login}`,
  risk: { low: 'Riesgo general bajo', medium: 'Riesgo general medio', high: 'Riesgo general alto' },
  findingsCount: (count) => (count === 1 ? '1 hallazgo' : `${count} hallazgos`),
  architecture: 'Arquitectura',
  strengths: 'Puntos fuertes',
  findings: 'Hallazgos',
  noFindings: 'Lyzard no encontró nada que valga la pena reportar.',
  recommendations: 'Por dónde empezar',
  recommendation: 'Recomendación',
  severity: { critical: 'Crítico', major: 'Importante', minor: 'Menor', nit: 'Detalle' },
  category: {
    security: 'seguridad',
    bug: 'bug',
    reliability: 'confiabilidad',
    performance: 'rendimiento',
    architecture: 'arquitectura',
    maintainability: 'mantenibilidad',
    testing: 'tests',
    documentation: 'documentación',
    configuration: 'configuración',
    dependencies: 'dependencias',
  },
  lines: (start, end) => (start === end ? `línea ${start}` : `líneas ${start}–${end}`),
  coverage: (read, total, chars, charsTotal) => `Leyó ${read} de ${total} archivos (${chars} de ${charsTotal} caracteres).`,
  cost: (model, cost) => `Revisado con ${model}, unos ${cost}.`,
  anchor: {
    verified: (network, seq) => `Registrado en Stellar ${network} (registro #${seq}); este informe coincide con el registro.`,
    mismatch: 'Este informe no coincide con su registro en Stellar: lo cambiaron después de que Lyzard lo escribió.',
    unrecorded: 'Este informe no está registrado en Stellar.',
    transaction: 'transacción',
  },
  failed: 'La revisión no pudo terminar.',
  tryAgain: 'Probar de nuevo',
  backToRepository: 'Volver al repositorio',
  notices: {
    'review-started': 'Lyzard está revisando el pull request. El resultado aparece en el pull request en unos minutos.',
    'project-running': 'Ya hay una revisión del proyecto en curso para este repositorio.',
    'no-write': 'Para eso necesitás permiso de escritura en este repositorio.',
    'signed-out': 'Saliste de tu cuenta.',
    'sign-in-failed': 'GitHub no completó el ingreso. Probá de nuevo.',
    'not-found': 'Ese repositorio no está disponible para vos.',
  },
  notFound: 'Acá no hay nada.',
  serverError: 'Algo falló del lado de Lyzard. Probá de nuevo en un momento.',
  forbidden: 'No se pudo verificar este pedido. Recargá la página y probá de nuevo.',
};

const WEB_MESSAGES: Record<Language, WebMessages> = { en, es };

export function webMessagesFor(language: Language): WebMessages {
  return WEB_MESSAGES[language];
}

/** Spanish for browsers that prefer it over English, English otherwise. */
export function languageFromHeader(header: string | undefined): Language {
  const ranked = (header ?? '')
    .split(',')
    .map((part) => {
      const [tag = '', ...params] = part.trim().toLowerCase().split(';');
      const q = Number(params.find((param) => param.trim().startsWith('q='))?.split('=')[1] ?? '1');
      return { tag, q: Number.isFinite(q) ? q : 0 };
    })
    .filter((entry) => entry.tag !== '')
    .sort((a, b) => b.q - a.q);
  for (const { tag } of ranked) {
    if (tag === 'es' || tag.startsWith('es-')) return 'es';
    if (tag === 'en' || tag.startsWith('en-')) return 'en';
  }
  return 'en';
}
