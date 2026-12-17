import { redactSecrets } from '@/core/text';

/** HTML that is already safe to send; anything else interpolated into `html` is escaped. */
export class SafeHtml {
  constructor(readonly value: string) {}

  toString(): string {
    return this.value;
  }
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ESCAPES[char] ?? char);
}

export function raw(value: string): SafeHtml {
  return new SafeHtml(value);
}

function render(value: unknown): string {
  if (value instanceof SafeHtml) return value.value;
  if (Array.isArray(value)) return value.map(render).join('');
  if (value === null || value === undefined || value === false) return '';
  return escapeHtml(String(value));
}

/** Tagged template that escapes every interpolated value unless it is `SafeHtml`. */
export function html(strings: TemplateStringsArray, ...values: unknown[]): SafeHtml {
  let out = strings[0] ?? '';
  values.forEach((value, index) => {
    out += render(value) + (strings[index + 1] ?? '');
  });
  return new SafeHtml(out);
}

/** `code` spans and **bold**, on text that is escaped first. */
function inline(text: string): string {
  return text
    .split(/(`[^`\n]+`)/g)
    .map((part) => {
      if (part.length > 2 && part.startsWith('`') && part.endsWith('`')) return `<code>${escapeHtml(part.slice(1, -1))}</code>`;
      return escapeHtml(part).replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    })
    .join('');
}

/**
 * The small part of Markdown the model writes (paragraphs, lists, `code`, **bold**, fenced code),
 * rendered from escaped text, so model output can never add tags, attributes or links of its own.
 * Credentials it quotes are redacted first.
 */
export function markdown(source: string): SafeHtml {
  const lines = redactSecrets(source).replace(/\r\n/g, '\n').split('\n');
  const blocks: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    if (line.trim() === '') {
      index += 1;
      continue;
    }
    if (line.trimStart().startsWith('```')) {
      const code: string[] = [];
      index += 1;
      while (index < lines.length && !lines[index]!.trimStart().startsWith('```')) code.push(lines[index++]!);
      index += 1;
      blocks.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`);
      continue;
    }
    const bullet = /^\s*[-*]\s+/;
    const numbered = /^\s*\d+[.)]\s+/;
    const list = bullet.test(line) ? bullet : numbered.test(line) ? numbered : null;
    if (list) {
      const items: string[] = [];
      while (index < lines.length && list.test(lines[index]!)) items.push(`<li>${inline(lines[index++]!.replace(list, ''))}</li>`);
      const tag = list === bullet ? 'ul' : 'ol';
      blocks.push(`<${tag}>${items.join('')}</${tag}>`);
      continue;
    }
    const paragraph: string[] = [];
    while (index < lines.length && lines[index]!.trim() !== '' && !bullet.test(lines[index]!) && !numbered.test(lines[index]!) && !lines[index]!.trimStart().startsWith('```')) {
      paragraph.push(lines[index++]!.trim());
    }
    blocks.push(`<p>${inline(paragraph.join(' '))}</p>`);
  }
  return new SafeHtml(blocks.join('\n'));
}

/** One line of model text: inline Markdown only, no blocks. */
export function inlineMarkdown(source: string): SafeHtml {
  return new SafeHtml(inline(redactSecrets(source).replace(/\s*\n\s*/g, ' ')));
}
