import { defuseTags, numberLines, promptAttribute, truncate } from '@/core/text';
import { type ParsedPatch, annotatePatch, countChangedLines, parsePatch } from '@/diff/patch';

export interface SourceFile {
  path: string;
  previousPath: string | null;
  status: string;
  /** Unified diff of the file (null for binary or huge files). */
  patch: string | null;
  /** Full text of the new version (null when deleted, binary, too large or not loaded). */
  content: string | null;
}

export interface PreparedContext {
  /** Prompt section with the diff and file contents. */
  text: string;
  parsed: Map<string, ParsedPatch>;
  contents: Map<string, string>;
  /** Files whose diff Claude saw; findings on other files are dropped. */
  included: Set<string>;
  omitted: string[];
}

const MAX_PATCH_CHARS = 80_000;
const MAX_FILE_CHARS = 150_000;

/**
 * Builds the diff part of a prompt within a character budget. Diffs come first (largest changes
 * first), then the full new version of each file while the budget lasts, so Claude can check the
 * code around each change.
 */
export function prepareDiffContext(files: SourceFile[], budgetChars: number, includeContents = true): PreparedContext {
  const parsed = new Map<string, ParsedPatch>();
  for (const file of files) if (file.patch) parsed.set(file.path, parsePatch(file.patch));

  const byImpact = [...files]
    .filter((file) => parsed.has(file.path))
    .sort((a, b) => countChangedLines(parsed.get(b.path)!) - countChangedLines(parsed.get(a.path)!));

  let remaining = budgetChars;
  const included = new Set<string>();
  const omitted: string[] = files.filter((file) => !parsed.has(file.path)).map((file) => file.path);
  const diffBlocks = new Map<string, string>();

  for (const file of byImpact) {
    const annotated = truncate(annotatePatch(parsed.get(file.path)!), MAX_PATCH_CHARS);
    const renamed = file.previousPath ? ` previous_path="${promptAttribute(file.previousPath)}"` : '';
    const block = `<diff path="${promptAttribute(file.path)}" status="${file.status}"${renamed}>\n${defuseTags(annotated)}\n</diff>`;
    if (block.length > remaining) {
      omitted.push(file.path);
      continue;
    }
    remaining -= block.length;
    included.add(file.path);
    diffBlocks.set(file.path, block);
  }

  const contents = new Map<string, string>();
  const fileBlocks: string[] = [];
  if (includeContents) {
    for (const file of byImpact) {
      if (!included.has(file.path) || file.content === null || file.content.length > MAX_FILE_CHARS) continue;
      const block = `<file path="${promptAttribute(file.path)}" note="full new version, line-numbered">\n${defuseTags(numberLines(file.content))}\n</file>`;
      if (block.length > remaining) continue;
      remaining -= block.length;
      contents.set(file.path, file.content);
      fileBlocks.push(block);
    }
  }

  const listing = files
    .map((file) => `- ${promptAttribute(file.path)} (${file.status}${included.has(file.path) ? '' : ', not shown'})`)
    .join('\n');
  const sections = [
    `<changed_files>\n${listing}\n</changed_files>`,
    ...byImpact.filter((file) => diffBlocks.has(file.path)).map((file) => diffBlocks.get(file.path)!),
    ...fileBlocks,
  ];
  if (omitted.length > 0) {
    sections.push(`<omitted_files reason="binary, too large or over the context budget">\n${omitted.map((path) => promptAttribute(path)).join('\n')}\n</omitted_files>`);
  }

  return { text: sections.join('\n\n'), parsed, contents, included, omitted };
}
