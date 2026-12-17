const ZERO_WIDTH_SPACE = String.fromCharCode(0x200b);

/**
 * Cleans text written by the model before it is posted to GitHub: hidden HTML comments could forge
 * Lyzard's own markers, and bare @mentions would notify people who never asked to be pinged.
 */
export function sanitizeModelText(text: string): string {
  return text
    .replace(/<!--/g, '&lt;!--')
    .replace(/-->/g, '--&gt;')
    .replace(/@(?=[A-Za-z0-9])/g, `@${ZERO_WIDTH_SPACE}`);
}

/** Wraps code in a fence longer than any backtick run inside it. */
export function fence(code: string, language = ''): string {
  const longestRun = Math.max(2, ...Array.from(code.matchAll(/`+/g), (match) => match[0].length));
  const marker = '`'.repeat(longestRun + 1);
  return `${marker}${language}\n${code.replace(/\n$/, '')}\n${marker}`;
}

export function truncate(text: string, max: number, marker = '\n… (truncated)'): string {
  if (text.length <= max) return text;
  return text.slice(0, Math.max(0, max - marker.length)) + marker;
}

/** Keeps the end of a long text (logs usually explain the failure at the bottom). */
export function tail(text: string, max: number): string {
  if (text.length <= max) return text;
  return `(… ${text.length - max} earlier characters omitted)\n` + text.slice(text.length - max);
}

export function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

export function formatTokens(count: number): string {
  if (count < 1000) return String(count);
  return `${(count / 1000).toFixed(1)}k`;
}

export function numberLines(content: string, start = 1): string {
  const lines = content.split('\n');
  const width = String(start + lines.length - 1).length;
  return lines.map((line, index) => `${String(start + index).padStart(width)}| ${line}`).join('\n');
}

export function escapeTableCell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
}
