import { readFileSync, statSync } from 'node:fs';
import type { ParsedSourceId, ResolveContext, ResolvedSource, SourceResolver } from './types.js';
import { normalizeLineEndings, sha256Hex } from './fileResolver.js';
import { buildSectionSourceId, resolveRepoPath } from './sourceUri.js';

export interface MarkdownSection {
  headingPath: string[];
  slug: string;
  level: number;
  title: string;
  content: string;
  /** 1-based line numbers of the heading and inclusive last body line. */
  startLine: number;
  endLine: number;
}

interface HeadingFrame {
  level: number;
  headingPath: string[];
}

interface FenceState {
  char: '`' | '~';
  length: number;
}

export function slugifyHeading(title: string): string {
  const normalized = title
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[`*_~[\]()#>!?.,:;'"“”‘’/\\|{}+=@$%^&]/g, '')
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .trim();
  const slug = normalized.replace(/\s+/gu, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '');
  return slug || 'section';
}

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;

function headingText(raw: string | undefined): string {
  if (!raw) return '';
  // Strip an optional CommonMark closing sequence of #s preceded by whitespace.
  return raw.replace(/[ \t]+#+[ \t]*$/, '').trim();
}

/** Split Markdown ATX sections, ignoring # lines inside fenced code blocks. */
export function parseMarkdownSections(content: string): MarkdownSection[] {
  const lines = normalizeLineEndings(content).split('\n');
  const sections: MarkdownSection[] = [];
  const stack: HeadingFrame[] = [];
  const usedByParent = new Map<string, Set<string>>();

  let fence: FenceState | null = null;
  let current: {
    headingPath: string[];
    slug: string;
    level: number;
    title: string;
    startLine: number;
    bodyLines: string[];
  } | null = null;

  const finishCurrent = (): void => {
    if (!current) return;
    const body = current.bodyLines.join('\n').replace(/^\n+/, '').replace(/\n+$/, '');
    // Keep empty parent headings in the parsed tree (they still disambiguate
    // descendants), but listSectionSourceIds/resolveMarkdownSection exclude
    // them: an empty body cannot become a stored source.
    sections.push({
      headingPath: current.headingPath,
      slug: current.slug,
      level: current.level,
      title: current.title,
      content: body,
      startLine: current.startLine,
      endLine: current.startLine + current.bodyLines.length,
    });
    current = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;

    if (fence) {
      current?.bodyLines.push(line);
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (close && close[1]![0] === fence.char && close[1]!.length >= fence.length) {
        fence = null;
      }
      continue;
    }

    const fenceOpen = FENCE_OPEN.exec(line);
    if (fenceOpen) {
      const marker = fenceOpen[1]!;
      fence = { char: marker[0] as '`' | '~', length: marker.length };
      current?.bodyLines.push(line);
      continue;
    }

    const headingMatch = HEADING.exec(line);
    if (headingMatch) {
      const level = headingMatch[1]!.length;
      const title = headingText(headingMatch[2]);
      const baseSlug = slugifyHeading(title);

      while (stack.length && stack[stack.length - 1]!.level >= level) stack.pop();
      const parentPath = stack.length ? stack[stack.length - 1]!.headingPath : [];
      const parentKey = parentPath.join('/');
      const used = usedByParent.get(parentKey) ?? new Set<string>();
      let slug = baseSlug;
      let suffix = 1;
      while (used.has(slug)) {
        slug = `${baseSlug}-${suffix}`;
        suffix += 1;
      }
      used.add(slug);
      usedByParent.set(parentKey, used);
      const headingPath = [...parentPath, slug];
      stack.push({ level, headingPath });

      finishCurrent();
      current = {
        headingPath,
        slug,
        level,
        title,
        startLine: i + 1,
        bodyLines: [],
      };
      continue;
    }

    current?.bodyLines.push(line);
  }
  finishCurrent();
  return sections;
}

export function listMarkdownSections(relpath: string, content: string): MarkdownSection[] {
  void relpath;
  return parseMarkdownSections(content);
}

export function listSectionSourceIds(relpath: string, content: string): string[] {
  return parseMarkdownSections(content)
    .filter((section) => section.content.trim().length > 0)
    .map((section) => buildSectionSourceId(relpath, section.headingPath));
}

export function resolveMarkdownSection(parsed: ParsedSourceId, context: ResolveContext): ResolvedSource | null {
  if (parsed.level !== 'section') return null;
  try {
    const fullPath = resolveRepoPath(context.repoRoot, parsed.relpath);
    if (!statSync(fullPath).isFile()) return null;
    const content = normalizeLineEndings(readFileSync(fullPath, 'utf8'));
    const target = parsed.fragment;
    const section = parseMarkdownSections(content).find((item) => item.headingPath.join('/') === target);
    if (!section || !section.content.trim()) return null;
    return {
      sourceId: parsed.raw,
      level: 'section',
      relpath: parsed.relpath,
      content: section.content,
      digest: sha256Hex(section.content),
      headingPath: section.headingPath,
      startLine: section.startLine,
      endLine: section.endLine,
    };
  } catch {
    return null;
  }
}

export const markdownResolver: SourceResolver = {
  level: 'section',
  supports(parsed: ParsedSourceId): boolean {
    return parsed.level === 'section';
  },
  resolve: resolveMarkdownSection,
};
