import { readFileSync, statSync } from 'node:fs';
import type {
  ParsedSourceId,
  ResolveContext,
  ResolvedSource,
  SourceResolver,
  SymbolDescriptor,
  SymbolExtractorPort,
} from './types.js';
import { sha256Hex } from './fileResolver.js';
import { buildSymbolSourceId, resolveRepoPath } from './sourceUri.js';

/* ---------------------------------------------------------------------------
 * Minimal deterministic JS/TS lexer
 * ------------------------------------------------------------------------- */

interface Token {
  kind: 'ident' | 'number' | 'string' | 'template' | 'regex' | 'punct';
  value: string;
  start: number;
  end: number;
  line: number;
}

const ID_START = /[A-Za-z_$]/;
const ID_PART = /[A-Za-z0-9_$]/;
const UNICODE_ID_START = /[\p{L}\p{Nl}]/u;
const UNICODE_ID_PART = /[\p{L}\p{N}\p{Mn}\p{Mc}\u200c\u200d]/u;

function isIdStart(char: string | undefined): boolean {
  if (!char) return false;
  return ID_START.test(char) || (char.charCodeAt(0) > 127 && UNICODE_ID_START.test(char));
}
function isIdPart(char: string | undefined): boolean {
  if (!char) return false;
  return ID_PART.test(char) || (char.charCodeAt(0) > 127 && UNICODE_ID_PART.test(char));
}

const REGEX_PRECEDER_KEYWORDS = new Set([
  'return', 'case', 'throw', 'typeof', 'instanceof', 'in', 'of', 'delete', 'void',
  'new', 'yield', 'await', 'else', 'do',
]);
const REGEX_PRECEDER_PUNCT = new Set([
  '(', '[', '{', ',', ';', ':', '=', '!', '?', '&', '|', '+', '-', '*', '%', '<', '>', '~', '^',
]);

function regexAllowed(prev: Token | undefined, prevPrev: Token | undefined): boolean {
  if (!prev) return true;
  if (prev.kind === 'ident') return REGEX_PRECEDER_KEYWORDS.has(prev.value);
  if (prev.kind === 'punct') {
    if (prev.value === '>') return prevPrev?.value === '=';
    return REGEX_PRECEDER_PUNCT.has(prev.value);
  }
  return false;
}

function lexJs(source: string): Token[] {
  const tokens: Token[] = [];
  const n = source.length;
  let i = 0;
  let line = 1;

  const scanString = (quote: string, start: number, startLine: number): { end: number; line: number } => {
    let j = start + 1;
    let ln = startLine;
    while (j < n) {
      const c = source[j]!;
      if (c === '\\') {
        if (source[j + 1] === '\n') ln++;
        j += 2;
        continue;
      }
      if (c === '\n') {
        ln++;
        if (quote !== '`') return { end: j, line: ln };
      }
      if (c === quote) return { end: j + 1, line: ln };
      j++;
    }
    return { end: n, line: ln };
  };

  const scanRegex = (start: number, startLine: number): { end: number; line: number } | null => {
    let j = start + 1;
    let inClass = false;
    while (j < n) {
      const c = source[j]!;
      if (c === '\\') {
        j += 2;
        continue;
      }
      if (c === '\n') return null;
      if (c === '[') inClass = true;
      else if (c === ']') inClass = false;
      else if (c === '/' && !inClass) {
        j++;
        while (j < n && /[A-Za-z]/.test(source[j]!)) j++;
        return { end: j, line: startLine };
      }
      j++;
    }
    return null;
  };

  const scanTemplate: (start: number, startLine: number) => { end: number; line: number } = (start, startLine) => {
    let j = start + 1;
    let ln = startLine;
    while (j < n) {
      const c = source[j]!;
      if (c === '\\') {
        if (source[j + 1] === '\n') ln++;
        j += 2;
        continue;
      }
      if (c === '`') return { end: j + 1, line: ln };
      if (c === '$' && source[j + 1] === '{') {
        const expr = scanTemplateExpression(j + 2, ln);
        j = expr.end;
        ln = expr.line;
        continue;
      }
      if (c === '\n') ln++;
      j++;
    }
    return { end: n, line: ln };
  };

  const scanTemplateExpression = (start: number, startLine: number): { end: number; line: number } => {
    let j = start;
    let ln = startLine;
    let braceDepth = 1;
    let prev: Token | undefined;
    let prevPrev: Token | undefined;
    const emit = (kind: Token['kind'], startPos: number, endPos: number, tokenLine: number): void => {
      prevPrev = prev;
      prev = { kind, value: source.slice(startPos, endPos), start: startPos, end: endPos, line: tokenLine };
    };

    while (j < n && braceDepth > 0) {
      const c = source[j]!;
      if (c === '\n') { ln++; j++; continue; }
      if (c === ' ' || c === '\t' || c === '\r' || c === '\f' || c === '\v') { j++; continue; }
      if (c === '/' && source[j + 1] === '/') {
        while (j < n && source[j] !== '\n') j++;
        continue;
      }
      if (c === '/' && source[j + 1] === '*') {
        j += 2;
        while (j < n && !(source[j] === '*' && source[j + 1] === '/')) {
          if (source[j] === '\n') ln++;
          j++;
        }
        j += 2;
        continue;
      }
      if (c === '\'' || c === '"') {
        const startPos = j;
        const res = scanString(c, j, ln);
        emit('string', startPos, res.end, ln);
        ln = res.line;
        j = res.end;
        continue;
      }
      if (c === '`') {
        const startPos = j;
        const res = scanTemplate(j, ln);
        emit('template', startPos, res.end, ln);
        ln = res.line;
        j = res.end;
        continue;
      }
      if (c === '/' && regexAllowed(prev, prevPrev)) {
        const res = scanRegex(j, ln);
        if (res) {
          emit('regex', j, res.end, ln);
          j = res.end;
          continue;
        }
      }
      if (c === '{') { emit('punct', j, j + 1, ln); braceDepth++; j++; continue; }
      if (c === '}') {
        emit('punct', j, j + 1, ln);
        braceDepth--;
        j++;
        continue;
      }
      if (isIdStart(c)) {
        const startPos = j;
        j++;
        while (j < n && isIdPart(source[j])) j++;
        emit('ident', startPos, j, ln);
        continue;
      }
      emit('punct', j, j + 1, ln);
      j++;
    }
    return { end: j, line: ln };
  };

  while (i < n) {
    const c = source[i]!;
    if (c === '\n') { line++; i++; continue; }
    if (c === ' ' || c === '\t' || c === '\r' || c === '\f' || c === '\v') { i++; continue; }
    if (c === '/' && source[i + 1] === '/') {
      while (i < n && source[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && source[i + 1] === '*') {
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') line++;
        i++;
      }
      i += 2;
      continue;
    }
    if (c === '\'' || c === '"') {
      const start = i;
      const startLine = line;
      const res = scanString(c, i, line);
      tokens.push({ kind: 'string', value: source.slice(start, res.end), start, end: res.end, line: startLine });
      line = res.line;
      i = res.end;
      continue;
    }
    if (c === '`') {
      const start = i;
      const startLine = line;
      const res = scanTemplate(i, line);
      tokens.push({ kind: 'template', value: source.slice(start, res.end), start, end: res.end, line: startLine });
      line = res.line;
      i = res.end;
      continue;
    }
    const prev = tokens[tokens.length - 1];
    const prevPrev = tokens[tokens.length - 2];
    if (c === '/' && regexAllowed(prev, prevPrev)) {
      const res = scanRegex(i, line);
      if (res) {
        tokens.push({ kind: 'regex', value: source.slice(i, res.end), start: i, end: res.end, line });
        i = res.end;
        continue;
      }
    }
    if (isIdStart(c)) {
      const start = i;
      i++;
      while (i < n && isIdPart(source[i])) i++;
      tokens.push({ kind: 'ident', value: source.slice(start, i), start, end: i, line });
      continue;
    }
    if (/[0-9]/.test(c)) {
      const start = i;
      i++;
      while (i < n && /[0-9A-Za-z_.]/.test(source[i]!)) i++;
      tokens.push({ kind: 'number', value: source.slice(start, i), start, end: i, line });
      continue;
    }
    tokens.push({ kind: 'punct', value: c, start: i, end: i + 1, line });
    i++;
  }
  return tokens;
}

function matchBrackets(tokens: Token[]): Map<number, number> {
  const stacks: Record<string, number[]> = { '(': [], '[': [], '{': [] };
  const partner: Record<string, string> = { ')': '(', ']': '[', '}': '{' };
  const match = new Map<number, number>();
  for (let i = 0; i < tokens.length; i++) {
    const value = tokens[i]!.value;
    if (value === '(' || value === '[' || value === '{') {
      stacks[value]!.push(i);
    } else if (value === ')' || value === ']' || value === '}') {
      const open = stacks[partner[value]!]!.pop();
      if (open !== undefined) {
        match.set(open, i);
        match.set(i, open);
      }
    }
  }
  return match;
}

function braceDepths(tokens: Token[]): number[] {
  const depths: number[] = [];
  let depth = 0;
  for (const token of tokens) {
    depths.push(depth);
    if (token.value === '{') depth++;
    else if (token.value === '}') depth = Math.max(0, depth - 1);
  }
  return depths;
}

function containsArrowOrFunction(tokens: Token[], from: number, to: number): boolean {
  for (let i = from; i <= to && i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.kind === 'ident' && token.value === 'function') return true;
    if (token.value === '=' && tokens[i + 1]?.value === '>') return true;
  }
  return false;
}

const MODIFIER_KEYWORDS = new Set([
  'export', 'default', 'declare', 'abstract', 'async', 'public', 'private', 'protected',
  'static', 'readonly', 'override', 'accessor',
]);
const CLASS_MEMBER_MODIFIERS = new Set([
  'public', 'private', 'protected', 'static', 'readonly', 'override', 'abstract',
  'declare', 'accessor', 'async',
]);
const DECLARATION_STARTERS = new Set([
  'export', 'import', 'function', 'class', 'interface', 'type', 'const', 'let', 'var',
  'declare', 'enum', 'namespace', 'module', 'abstract', 'async', 'default',
]);
const CONTINUATION_END = new Set([
  '=', ',', '.', ':', '(', '[', '{', '+', '-', '*', '/', '%', '&', '|', '^', '!', '?', '>', '<', '=>',
]);

function declarationPrefixStart(tokens: Token[], idx: number): number {
  let start = idx;
  while (start > 0) {
    const prev = tokens[start - 1]!;
    if (prev.kind === 'ident' && MODIFIER_KEYWORDS.has(prev.value)) {
      start--;
      continue;
    }
    break;
  }
  return start;
}

function findStatementEnd(tokens: Token[], startIdx: number): number {
  let depth = 0;
  for (let i = startIdx; i < tokens.length; i++) {
    const token = tokens[i]!;
    const value = token.value;
    if (value === '(' || value === '[' || value === '{') { depth++; continue; }
    if (value === ')' || value === ']' || value === '}') {
      if (depth === 0) return Math.max(startIdx, i - 1);
      depth--;
      continue;
    }
    if (depth !== 0) continue;
    if (value === ';') return i;
    if (i > startIdx && token.line > tokens[i - 1]!.line && DECLARATION_STARTERS.has(value)) {
      if (!CONTINUATION_END.has(tokens[i - 1]!.value)) return i - 1;
    }
  }
  return tokens.length - 1;
}

function extractJsSymbols(content: string): SymbolDescriptor[] {
  const tokens = lexJs(content);
  const match = matchBrackets(tokens);
  const depths = braceDepths(tokens);
  const symbols: SymbolDescriptor[] = [];
  const seen = new Set<string>();

  const add = (
    symbolPath: string,
    kind: SymbolDescriptor['kind'],
    startTok: number,
    endTok: number,
  ): void => {
    if (!symbolPath || seen.has(symbolPath)) return;
    const startToken = tokens[startTok];
    const endToken = tokens[endTok];
    if (!startToken || !endToken) return;
    seen.add(symbolPath);
    symbols.push({
      symbolPath,
      kind,
      startIndex: startToken.start,
      endIndex: endToken.end,
      startLine: startToken.line,
      endLine: endToken.line,
    });
  };

  const parseClassMembers = (className: string, open: number, close: number): void => {
    let m = open + 1;
    while (m < close) {
      if (tokens[m]!.value === ';') { m++; continue; }
      const memberStart = m;

      // Decorators
      while (m < close && tokens[m]!.value === '@') {
        m++;
        if (m < close && tokens[m]!.kind === 'ident') m++;
        while (m < close && tokens[m]!.value === '.') m += 2;
        if (m < close && tokens[m]!.value === '(') {
          const closed = match.get(m);
          if (closed !== undefined) m = closed + 1;
        }
      }
      // Modifiers
      while (m < close && tokens[m]!.kind === 'ident' && CLASS_MEMBER_MODIFIERS.has(tokens[m]!.value)) {
        m++;
      }
      if (m < close && tokens[m]!.value === '*') m++;
      if (m >= close) break;

      let name: string | undefined;
      const nameToken = tokens[m]!;
      if (nameToken.kind === 'ident' || nameToken.kind === 'string' || nameToken.kind === 'number') {
        name = nameToken.kind === 'string' ? nameToken.value.slice(1, -1) : nameToken.value;
        m++;
      } else if (nameToken.value === '[') {
        const closed = match.get(m);
        if (closed === undefined) { m++; continue; }
        m = closed + 1;
      } else {
        m++;
        continue;
      }
      while (m < close && (tokens[m]!.value === '?' || tokens[m]!.value === '!')) m++;

      // Scan forward to the member kind marker at this level (skipping generic params).
      let j = m;
      let genericDepth = 0;
      while (j < close) {
        const v = tokens[j]!.value;
        if (v === '<') { genericDepth += 1; j++; continue; }
        if (genericDepth > 0) {
          // `=>` is lexed as separate '=' and '>' tokens; an arrow token must
          // not close a generic parameter list (e.g. `foo<T extends () => void>`).
          if (v === '>' && tokens[j - 1]?.value !== '=') genericDepth -= 1;
          j++;
          continue;
        }
        if (v === '(' || v === '=' || v === ';' || v === '{' || v === '}') break;
        j++;
      }
      if (j >= close) break;

      const marker = tokens[j]!.value;
      if (marker === '(') {
        const closeParen = match.get(j);
        if (closeParen === undefined) { m = j + 1; continue; }
        let k = closeParen + 1;
        let bodyOpen = -1;
        let semicolonAt = -1;
        while (k < close) {
          const v = tokens[k]!.value;
          if (v === '{') {
            const closedBody = match.get(k);
            if (closedBody !== undefined && tokens[closedBody + 1]?.value === '{') {
              k = closedBody + 1;
              continue;
            }
            bodyOpen = k;
            break;
          }
          if (v === ';') { semicolonAt = k; break; }
          if (v === '=') break;
          k++;
        }
        if (bodyOpen >= 0) {
          const bodyClose = match.get(bodyOpen);
          if (bodyClose !== undefined) {
            if (name) add(`${className}.${name}`, 'method', memberStart, bodyClose);
            m = bodyClose + 1;
            continue;
          }
        }
        if (semicolonAt >= 0) {
          if (name) add(`${className}.${name}`, 'method', memberStart, semicolonAt);
          m = semicolonAt + 1;
          continue;
        }
        m = j + 1;
        continue;
      }

      if (marker === '=') {
        // Property initializer (possibly an arrow/function field).
        let depth = 0;
        let end = close - 1;
        for (let k = j + 1; k < close; k++) {
          const v = tokens[k]!.value;
          if (v === '(' || v === '[' || v === '{') depth++;
          else if (v === ')' || v === ']' || v === '}') depth--;
          else if (depth === 0 && v === ';') { end = k; break; }
          else if (depth === 0 && k > j + 1 && tokens[k]!.line > tokens[k - 1]!.line
            && (tokens[k]!.kind === 'ident' || tokens[k]!.value === '@')
            && !CONTINUATION_END.has(tokens[k - 1]!.value)) {
            end = k - 1;
            break;
          }
        }
        if (name && containsArrowOrFunction(tokens, j + 1, end)) {
          add(`${className}.${name}`, 'method', memberStart, end);
        }
        m = end + 1;
        continue;
      }

      if (marker === '{') {
        const closedBlock = match.get(j);
        m = closedBlock !== undefined ? closedBlock + 1 : j + 1;
        continue;
      }
      m = j + 1;
    }
  };

  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i]!;
    if (depths[i] !== 0 || token.kind !== 'ident') { i++; continue; }

    if (token.value === 'function') {
      const startTok = declarationPrefixStart(tokens, i);
      let j = i + 1;
      if (tokens[j]?.value === '*') j++;
      const nameToken = tokens[j];
      if (!nameToken || nameToken.kind !== 'ident') { i++; continue; }
      let p = j + 1;
      while (p < tokens.length && tokens[p]!.value !== '(' && tokens[p]!.value !== '{') p++;
      if (tokens[p]?.value !== '(') { i++; continue; }
      const closeParen = match.get(p);
      if (closeParen === undefined) { i++; continue; }
      let bodyOpen = -1;
      for (let k = closeParen + 1; k < tokens.length; k++) {
        const v = tokens[k]!.value;
        if (v === '{') {
          const closed = match.get(k);
          if (closed !== undefined && tokens[closed + 1]?.value === '{') {
            k = closed + 1;
            continue;
          }
          bodyOpen = k;
          break;
        }
        if (v === ';') break;
      }
      if (bodyOpen < 0) { i = closeParen + 1; continue; }
      const bodyClose = match.get(bodyOpen);
      if (bodyClose === undefined) { i = bodyOpen + 1; continue; }
      add(nameToken.value, 'function', startTok, bodyClose);
      i = bodyClose + 1;
      continue;
    }

    if (token.value === 'class') {
      const startTok = declarationPrefixStart(tokens, i);
      const nameToken = tokens[i + 1];
      if (!nameToken || nameToken.kind !== 'ident') { i++; continue; }
      let open = -1;
      for (let k = i + 2; k < tokens.length; k++) {
        const v = tokens[k]!.value;
        if (v === '{') { open = k; break; }
        if (v === ';') break;
      }
      if (open < 0) { i++; continue; }
      const close = match.get(open);
      if (close === undefined) { i = open + 1; continue; }
      add(nameToken.value, 'class', startTok, close);
      parseClassMembers(nameToken.value, open, close);
      i = close + 1;
      continue;
    }

    if (token.value === 'interface') {
      const startTok = declarationPrefixStart(tokens, i);
      const nameToken = tokens[i + 1];
      if (!nameToken || nameToken.kind !== 'ident') { i++; continue; }
      let open = -1;
      for (let k = i + 2; k < tokens.length; k++) {
        if (tokens[k]!.value === '{') { open = k; break; }
        if (tokens[k]!.value === ';') break;
      }
      if (open < 0) { i++; continue; }
      const close = match.get(open);
      if (close === undefined) { i = open + 1; continue; }
      add(nameToken.value, 'interface', startTok, close);
      i = close + 1;
      continue;
    }

    if (token.value === 'enum') {
      const startTok = declarationPrefixStart(tokens, i);
      const nameToken = tokens[i + 1];
      if (!nameToken || nameToken.kind !== 'ident') { i++; continue; }
      let open = -1;
      for (let k = i + 2; k < tokens.length; k++) {
        if (tokens[k]!.value === '{') { open = k; break; }
      }
      if (open < 0) { i++; continue; }
      const close = match.get(open);
      if (close === undefined) { i = open + 1; continue; }
      add(nameToken.value, 'enum', startTok, close);
      i = close + 1;
      continue;
    }

    if (token.value === 'type') {
      const startTok = declarationPrefixStart(tokens, i);
      const nameToken = tokens[i + 1];
      if (!nameToken || nameToken.kind !== 'ident') { i++; continue; }
      const end = findStatementEnd(tokens, i);
      add(nameToken.value, 'type', startTok, end);
      i = end + 1;
      continue;
    }

    if (token.value === 'const' || token.value === 'let' || token.value === 'var') {
      const startTok = declarationPrefixStart(tokens, i);
      const nameToken = tokens[i + 1];
      if (!nameToken || nameToken.kind !== 'ident') { i++; continue; }
      let eq = -1;
      for (let k = i + 2; k < tokens.length; k++) {
        const v = tokens[k]!.value;
        if (v === ';') break;
        if (v === '=' && tokens[k + 1]?.value !== '>') { eq = k; break; }
      }
      if (eq < 0) { i++; continue; }
      const end = findStatementEnd(tokens, i);
      if (containsArrowOrFunction(tokens, eq + 1, end)) {
        add(nameToken.value, 'function', startTok, end);
      }
      i = end + 1;
      continue;
    }

    i++;
  }
  return symbols.sort((a, b) => a.startIndex - b.startIndex);
}

export function normalizeJsCode(raw: string): string {
  return lexJs(raw).map((token) => token.value).join(' ');
}

/* ---------------------------------------------------------------------------
 * Python symbol extraction and normalization
 * ------------------------------------------------------------------------- */

interface PyLineInfo {
  raw: string;
  line: number; // 1-based
  indent: number;
  isCode: boolean; // non-blank, non-comment, outside multiline string
  startsStatement: boolean; // code line at paren depth 0 before it
  codeText: string; // line with comments/strings blanked for keyword matching
}

function analyzePythonLines(content: string): PyLineInfo[] {
  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  const result: PyLineInfo[] = [];
  let triple: '"""' | "'''" | null = null;
  let parenDepth = 0;
  let continuedLine = false;

  for (let idx = 0; idx < lines.length; idx++) {
    const raw = lines[idx]!;
    let indent = 0;
    let p = 0;
    while (p < raw.length) {
      if (raw[p] === ' ') { indent++; p++; }
      else if (raw[p] === '\t') { indent += 4; p++; }
      else break;
    }
    const depthBefore = parenDepth;
    const continuedBefore = continuedLine;
    let codeText = '';
    let hasCode = false;
    let i = 0;
    let localTriple: '"""' | "'''" | null = triple;

    // Preserve leading indent in codeText (spaces only).
    for (let k = 0; k < p; k++) codeText += raw[k] === '\t' ? '    ' : raw[k]!;

    while (i < raw.length) {
      const rest = raw.slice(i);
      if (localTriple) {
        const closeIdx = rest.indexOf(localTriple);
        if (closeIdx < 0) { i = raw.length; break; }
        i += closeIdx + 3;
        localTriple = null;
        continue;
      }
      const c = raw[i]!;
      if (c === '#') break;
      if (raw.startsWith('"""', i) || raw.startsWith("'''", i)) {
        const quote = raw.startsWith('"""', i) ? '"""' : "'''";
        const closeIdx = raw.indexOf(quote, i + 3);
        if (closeIdx < 0) {
          localTriple = quote as '"""' | "'''";
          i = raw.length;
          break;
        }
        i = closeIdx + 3;
        codeText += '""';
        hasCode = hasCode || codeText.trim().length > 0;
        continue;
      }
      if (c === '\'' || c === '"') {
        const quote = c;
        i++;
        while (i < raw.length) {
          if (raw[i] === '\\') { i += 2; continue; }
          if (raw[i] === quote) { i++; break; }
          i++;
        }
        codeText += '""';
        continue;
      }
      if (c === '(' || c === '[' || c === '{') parenDepth++;
      else if (c === ')' || c === ']' || c === '}') parenDepth = Math.max(0, parenDepth - 1);
      codeText += c;
      if (!/\s/.test(c)) hasCode = true;
      i++;
    }
    triple = localTriple;
    const codeTrimmed = codeText.trim();
    const isCode = hasCode && codeTrimmed.length > 0;
    // An explicit backslash continues the current logical line even when the
    // bracket depth is zero. Parenthesized continuations are covered by
    // `depthBefore > 0` on the following lines.
    const endsWithBackslash = isCode && /\\\s*$/.test(codeTrimmed);
    continuedLine = endsWithBackslash;
    result.push({
      raw,
      line: idx + 1,
      indent,
      isCode,
      // A statement starts where a line begins at depth zero; it does NOT need
      // to end at depth zero (multi-line def/class signatures and assignments
      // continue over following lines).
      startsStatement: isCode && depthBefore === 0 && !continuedBefore,
      codeText,
    });
  }
  return result;
}

interface PyHeader {
  kind: 'def' | 'class';
  name: string;
  indent: number;
  startLineIndex: number; // 0-based including decorators
  headerLineIndex: number;
  endLineIndex: number; // inclusive
  symbolPath: string | null;
  parentClass: string | null;
}

function extractPythonSymbols(content: string): SymbolDescriptor[] {
  const lines = analyzePythonLines(content);
  const headers: PyHeader[] = [];
  const defRegex = /^\s*(async\s+def|def)\s+([A-Za-z_]\w*)\s*\(/;
  const classRegex = /^\s*class\s+([A-Za-z_]\w*)\b/;

  for (let i = 0; i < lines.length; i++) {
    const info = lines[i]!;
    if (!info.isCode) continue;
    const defMatch = defRegex.exec(info.codeText);
    const classMatch = classRegex.exec(info.codeText);
    if (!defMatch && !classMatch) continue;
    const kind: 'def' | 'class' = classMatch ? 'class' : 'def';
    const name = classMatch ? classMatch[1]! : defMatch![2]!;
    // Only statement-start lines (not inside parens/continuations).
    if (!info.startsStatement) continue;

    let startLineIndex = i;
    // Include directly preceding decorator lines at the same indentation.
    let d = i - 1;
    while (d >= 0) {
      const prev = lines[d]!;
      if (!prev.raw.trim()) break;
      const trimmed = prev.raw.trim();
      const prevIndent = prev.indent;
      if (trimmed.startsWith('@') && prevIndent === info.indent) {
        startLineIndex = d;
        d--;
        continue;
      }
      break;
    }
    headers.push({
      kind,
      name,
      indent: info.indent,
      startLineIndex,
      headerLineIndex: i,
      endLineIndex: lines.length - 1,
      symbolPath: null,
      parentClass: null,
    });
  }

  // Determine block ends: first subsequent statement-start code line with indent <= header indent.
  for (const header of headers) {
    header.endLineIndex = lines.length - 1;
    for (let j = header.headerLineIndex + 1; j < lines.length; j++) {
      const line = lines[j]!;
      if (!line.isCode) continue;
      if (!line.startsStatement) continue;
      if (line.indent <= header.indent) {
        header.endLineIndex = j - 1;
        break;
      }
    }
  }

  // Assign symbol paths based on nesting.
  const stack: PyHeader[] = [];
  for (const header of headers) {
    while (stack.length) {
      const top = stack[stack.length - 1]!;
      if (header.headerLineIndex > top.endLineIndex || header.indent <= top.indent) stack.pop();
      else break;
    }
    const parent = stack.length ? stack[stack.length - 1]! : null;
    if (!parent) {
      if (header.indent === 0) {
        header.symbolPath = header.name;
      }
    } else if (parent.kind === 'class' && parent.symbolPath) {
      header.symbolPath = header.kind === 'def' ? `${parent.symbolPath}.${header.name}` : `${parent.symbolPath}.${header.name}`;
      header.parentClass = parent.symbolPath;
    }
    stack.push(header);
  }

  const symbols: SymbolDescriptor[] = [];
  const seen = new Set<string>();
  for (const header of headers) {
    if (!header.symbolPath || seen.has(header.symbolPath)) continue;
    seen.add(header.symbolPath);
    const startLine = header.startLineIndex;
    const endLine = Math.max(header.headerLineIndex, header.endLineIndex);
    let startIndex = 0;
    for (let k = 0; k < startLine; k++) startIndex += lines[k]!.raw.length + 1;
    let endIndex = startIndex;
    for (let k = startLine; k <= endLine && k < lines.length; k++) {
      endIndex += lines[k]!.raw.length + (k < lines.length - 1 ? 1 : 0);
    }
    // Trim trailing newline added by slice up to end of last included line.
    symbols.push({
      symbolPath: header.symbolPath,
      kind: header.kind === 'class' ? 'class' : header.parentClass ? 'method' : 'function',
      startIndex,
      endIndex,
      startLine: startLine + 1,
      endLine: endLine + 1,
    });
  }
  return symbols.sort((a, b) => a.startIndex - b.startIndex);
}

export function normalizePythonCode(raw: string): string {
  // Remove line comments and collapse insignificant whitespace while preserving
  // indentation structure and string literals.
  const src = raw.replace(/\r\n?/g, '\n');
  const lines = src.split('\n');
  const output: Array<{ indent: number; text: string }> = [];
  let triple: '"""' | "'''" | null = null;

  for (const line of lines) {
    let i = 0;
    let out = '';
    let prevSpace = false;
    const leadingMatch = /^[ \t]*/.exec(line)![0];
    const leading = leadingMatch.replace(/\t/g, '    ').length;
    i = leadingMatch.length;
    out += ' '.repeat(leading);
    while (i < line.length) {
      const rest = line.slice(i);
      if (triple) {
        const close = rest.indexOf(triple);
        if (close < 0) {
          out += rest.replace(/[ \t]+$/, '');
          i = line.length;
          break;
        }
        out += rest.slice(0, close + 3);
        i += close + 3;
        triple = null;
        continue;
      }
      const c = line[i]!;
      if (c === '#') break;
      if (line.startsWith('"""', i) || line.startsWith("'''", i)) {
        const quote = line.startsWith('"""', i) ? '"""' : "'''";
        out += quote;
        i += 3;
        triple = quote as '"""' | "'''";
        continue;
      }
      if (c === '\'' || c === '"') {
        const quote = c;
        out += c;
        i++;
        while (i < line.length) {
          const sc = line[i]!;
          out += sc;
          if (sc === '\\' && i + 1 < line.length) {
            out += line[i + 1]!;
            i += 2;
            continue;
          }
          i++;
          if (sc === quote) break;
        }
        prevSpace = false;
        continue;
      }
      if (c === ' ' || c === '\t') {
        if (!prevSpace) out += ' ';
        prevSpace = true;
        i++;
        continue;
      }
      out += c;
      prevSpace = false;
      i++;
    }
    const trimmedEnd = out.replace(/[ \t]+$/, '');
    if (!trimmedEnd.trim()) continue; // blank / comment-only lines are insignificant
    const indentPart = /^ */.exec(trimmedEnd)![0];
    output.push({ indent: indentPart.length, text: trimmedEnd.slice(indentPart.length) });
  }

  if (!output.length) return '';
  const minIndent = Math.min(...output.map((entry) => entry.indent));
  return output
    .map((entry) => `${' '.repeat(Math.max(0, entry.indent - minIndent))}${entry.text}`)
    .join('\n');
}

/* ---------------------------------------------------------------------------
 * Public extractor interface and resolver
 * ------------------------------------------------------------------------- */

const JS_EXTENSION = /\.(?:[cm]?[jt]sx?)$/i;
const PYTHON_EXTENSION = /\.py$/i;

export function isJavaScriptLike(relpath: string): boolean {
  return JS_EXTENSION.test(relpath);
}
export function isPythonLike(relpath: string): boolean {
  return PYTHON_EXTENSION.test(relpath);
}

export const builtinSymbolExtractor: SymbolExtractorPort = {
  name: 'kairos-builtin-lexical',
  supports(relpath: string): boolean {
    return isJavaScriptLike(relpath) || isPythonLike(relpath);
  },
  extractSymbols(relpath: string, content: string): SymbolDescriptor[] {
    if (isJavaScriptLike(relpath)) return extractJsSymbols(content);
    if (isPythonLike(relpath)) return extractPythonSymbols(content);
    return [];
  },
  listSymbols(relpath: string, content: string): string[] {
    return this.extractSymbols(relpath, content).map((symbol) => symbol.symbolPath);
  },
  normalizeSymbol(raw: string, relpath: string): string {
    if (isPythonLike(relpath)) return normalizePythonCode(raw);
    if (isJavaScriptLike(relpath)) return normalizeJsCode(raw);
    return raw;
  },
};

export function listSymbols(relpath: string, content: string): string[] {
  return builtinSymbolExtractor.listSymbols(relpath, content);
}

export function listSymbolSourceIds(relpath: string, content: string): string[] {
  return listSymbols(relpath, content).map((symbolPath) => buildSymbolSourceId(relpath, symbolPath));
}

export function resolveSymbolSource(
  parsed: ParsedSourceId,
  context: ResolveContext,
  extractor: SymbolExtractorPort = builtinSymbolExtractor,
): ResolvedSource | null {
  if (parsed.level !== 'symbol' || !parsed.symbolPath) return null;
  try {
    const fullPath = resolveRepoPath(context.repoRoot, parsed.relpath);
    if (!statSync(fullPath).isFile()) return null;
    const content = readFileSync(fullPath, 'utf8').replace(/\r\n?/g, '\n');
    const descriptor = extractor.extractSymbols(parsed.relpath, content)
      .find((symbol) => symbol.symbolPath === parsed.symbolPath);
    if (!descriptor) return null;
    const rawSlice = content.slice(descriptor.startIndex, descriptor.endIndex);
    const normalized = extractor.normalizeSymbol(rawSlice, parsed.relpath);
    if (!normalized.trim()) return null;
    return {
      sourceId: parsed.raw,
      level: 'symbol',
      relpath: parsed.relpath,
      content: normalized,
      digest: sha256Hex(normalized),
      symbolPath: parsed.symbolPath,
      startLine: descriptor.startLine,
      endLine: descriptor.endLine,
    };
  } catch {
    return null;
  }
}

export function createSymbolResolver(extractor: SymbolExtractorPort = builtinSymbolExtractor): SourceResolver {
  return {
    level: 'symbol',
    supports(parsed: ParsedSourceId): boolean {
      return parsed.level === 'symbol';
    },
    resolve(parsed: ParsedSourceId, context: ResolveContext): ResolvedSource | null {
      return resolveSymbolSource(parsed, context, extractor);
    },
  };
}

export const symbolResolver: SourceResolver = createSymbolResolver();
