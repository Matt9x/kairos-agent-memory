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

/** Identifies the policy, independent of the package or SQLite schema version. */
export const BUILTIN_SYMBOL_NORMALIZATION_VERSION = 'kairos-lexical-v3';
/** Selection of JS / TS callable slices precedes normalization. */
export const BUILTIN_JS_CALLABLE_BOUNDARY_VERSION = 'kairos-js-callable-v8';

// Keep original offsets in descriptors. Count CRLF once, at LF.
function jsLineBreak(source: string, index: number): boolean {
  const c = source[index];
  return c === '\n' || c === '\u2028' || c === '\u2029' || (c === '\r' && source[index + 1] !== '\n');
}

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
        const crlf = source.startsWith('\r\n', j + 1);
        if (crlf || jsLineBreak(source, j + 1)) ln++;
        j += crlf ? 3 : 2;
        continue;
      }
      if (jsLineBreak(source, j)) {
        if (c === '\n' || c === '\r') return { end: j, line: ln };
        ln++;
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
      if (jsLineBreak(source, j)) return null;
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
        const crlf = source.startsWith('\r\n', j + 1);
        if (crlf || jsLineBreak(source, j + 1)) ln++;
        j += crlf ? 3 : 2;
        continue;
      }
      if (c === '`') return { end: j + 1, line: ln };
      if (c === '$' && source[j + 1] === '{') {
        const expr = scanTemplateExpression(j + 2, ln);
        j = expr.end;
        ln = expr.line;
        continue;
      }
      if (jsLineBreak(source, j)) ln++;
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
      if (jsLineBreak(source, j)) { ln++; j++; continue; }
      if (c === ' ' || c === '\t' || c === '\r' || c === '\f' || c === '\v') { j++; continue; }
      if (c === '/' && source[j + 1] === '/') {
        while (j < n && !jsLineBreak(source, j)) j++;
        continue;
      }
      if (c === '/' && source[j + 1] === '*') {
        j += 2;
        while (j < n && !(source[j] === '*' && source[j + 1] === '/')) {
          if (jsLineBreak(source, j)) ln++;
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
    if (jsLineBreak(source, i)) { line++; i++; continue; }
    if (c === ' ' || c === '\t' || c === '\r' || c === '\f' || c === '\v') { i++; continue; }
    if (c === '/' && source[i + 1] === '/') {
      while (i < n && !jsLineBreak(source, i)) i++;
      continue;
    }
    if (c === '/' && source[i + 1] === '*') {
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
        if (jsLineBreak(source, i)) line++;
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
  const stack: number[] = [];
  const partner: Record<string, string> = { ')': '(', ']': '[', '}': '{' };
  const match = new Map<number, number>();
  for (let i = 0; i < tokens.length; i++) {
    const value = tokens[i]!.value;
    if (value === '(' || value === '[' || value === '{') {
      stack.push(i);
    } else if (value === ')' || value === ']' || value === '}') {
      const open = stack.pop();
      if (open !== undefined && tokens[open]!.value === partner[value]) {
        match.set(open, i);
        match.set(i, open);
      } else {
        // A crossing delimiter makes every still-open enclosing span unsafe.
        stack.length = 0;
      }
    }
  }
  return match;
}

type DeclarationScope = 'file' | 'block' | 'other';
const CONTROL_GROUPS = new Set(['if', 'for', 'switch', 'while', 'catch']);
const BLOCK_PREFIXES = new Set([';', '{', '}', 'else', 'do', 'try', 'catch', 'finally']);

// A bare block can follow a simple assignment without an explicit semicolon.
// Restrict this cut to a complete single operand so a function body, class
// body or object following an operator keeps its original enclosing scope.
function blockAfterOperand(tokens: Token[], open: number): boolean {
  if (tokens[open - 2]?.value !== '=') return false;
  const operand = tokens[open - 1]!;
  return operand.kind !== 'punct' && !OPERAND_PREFIXES.has(operand.value) &&
    operand.value !== 'yield' && tokens[open]!.line > operand.line;
}

// var can overwrite an outer name even inside a control block. Only
// recognize plain blocks here. Never publish inner declarations as anchors.
function declarationScopes(tokens: Token[], match: Map<number, number>): DeclarationScope[] {
  const scopes: DeclarationScope[] = [];
  const stack: DeclarationScope[] = ['file'];
  for (let i = 0; i < tokens.length; i++) {
    const scope = stack[stack.length - 1]!;
    scopes.push(scope);
    if (tokens[i]!.value === '{') {
      const prev = tokens[i - 1]?.value;
      const head = prev === ')' ? match.get(i - 1) : undefined;
      const block = !prev || BLOCK_PREFIXES.has(prev) || blockAfterOperand(tokens, i) ||
        (head !== undefined && CONTROL_GROUPS.has(tokens[head - 1]?.value ?? ''));
      stack.push(block && scope !== 'other' ? 'block' : 'other');
    } else if (tokens[i]!.value === '}' && stack.length > 1) stack.pop();
  }
  return scopes;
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

function findStatementEnd(tokens: Token[], startIdx: number, declineVariable?: () => void): number {
  let depth = 0;
  for (let i = startIdx; i < tokens.length; i++) {
    const token = tokens[i]!;
    const value = token.value;
    if (depth === 0 && value === '{' && blockAfterOperand(tokens, i)) return i - 1;
    if (value === '(' || value === '[' || value === '{') { depth++; continue; }
    if (value === ')' || value === ']' || value === '}') {
      if (depth === 0) return Math.max(startIdx, i - 1);
      depth--;
      continue;
    }
    if (depth !== 0) continue;
    if (value === ';') return i;
    if (i > startIdx && token.line > tokens[i - 1]!.line) {
      // A control statement after an unterminated declaration owns its
      // block. Let the outer scan visit any var bindings in that block.
      // A property access such as obj.\nif() still belongs to the initializer.
      if ((CONTROL_GROUPS.has(value) || value === 'try' || value === 'do') &&
          tokens[i - 1]!.value !== '.') return i - 1;
      if (!DECLARATION_STARTERS.has(value)) continue;
      if (continuesExpression(tokens, i)) continue;
      if (declineVariable && possibleContinuation(tokens, i)) {
        // These may be expression continuations. Reject the partial prefix
        // and keep looking for the end without promoting a nested name.
        declineVariable();
        continue;
      }
      return i - 1;
    }
  }
  return tokens.length - 1;
}

const OPERAND_PREFIXES = new Set([
  'typeof', 'void', 'delete', 'new', 'await', 'in', 'instanceof', 'function', 'class',
  'as', 'satisfies', 'extends', 'keyof', 'readonly', 'infer',
]);
const INFIX_WORDS = new Set(['in', 'instanceof']);

const PREFIX_BEFORE_OPERAND = new Set([
  'typeof', 'void', 'delete', 'new', 'await', 'yield', 'in', 'instanceof', 'return', 'throw', 'case',
]);

// Punctuation is tokenized one character at a time. Only adjacent
// signs can form an update. Keep "n + +", "n++ +" and prefix "++"
// open for the next operand. TS can assert a target with one or more !.
function endsInPostfix(tokens: Token[], next: number): boolean {
  const last = tokens[next - 1]!;
  let at = next - 1;
  if (last.value === '+' || last.value === '-') {
    const first = tokens[at - 1];
    if (!first || first.value !== last.value || first.end !== last.start) return false;
    at -= 2;
  } else if (last.value !== '!') return false;
  while (tokens[at]?.value === '!' && tokens[at]!.line === last.line) at--;
  const target = tokens[at];
  if (!target || target.line !== last.line) return false;
  if (target.value === ']' || target.value === ')') return true;
  if (target.kind !== 'ident') return false;
  return tokens[at - 1]?.value === '.' || !PREFIX_BEFORE_OPERAND.has(target.value);
}

function continuesExpression(tokens: Token[], next: number): boolean {
  return CONTINUATION_END.has(tokens[next - 1]!.value) && !endsInPostfix(tokens, next);
}

/** A contextual keyword can also be an operand. Never accept the prefix as a declaration. */
function possibleContinuation(tokens: Token[], i: number): boolean {
  const previous = tokens[i - 1]!.value;
  return INFIX_WORDS.has(tokens[i]!.value) || previous === '~' ||
    (tokens[i - 2]?.value !== '.' && OPERAND_PREFIXES.has(previous));
}

// An initializer followed by a new statement can look like one long callable
// declaration without a semicolon. Leave the URI unavailable rather than
// inventing a cut. This guard never advances the scanner or extends a slice.
function uncertainInitializer(tokens: Token[], content: string, start: number, end: number): boolean {
  let depth = 0;
  for (let i = start; i <= end; i++) {
    const token = tokens[i]!;
    const v = token.value;
    const prev = tokens[i - 1]!;
    if (depth === 0 && i > start && token.line > prev.line &&
        /[\r\n\u2028\u2029]/.test(content.slice(prev.end, token.start))) {
      const prefix = prev.kind === 'ident' && tokens[i - 2]?.value !== '.' && OPERAND_PREFIXES.has(prev.value);
      const operand = prev.kind !== 'punct' || prev.value === ')' || prev.value === ']' || prev.value === '}';
      const update = (v === '+' || v === '-') && tokens[i + 1]?.value === v && tokens[i + 1]?.start === token.end;
      const newTerm = token.kind === 'number' || token.kind === 'string' ||
        (token.kind === 'ident' && v !== 'in' && v !== 'instanceof');
      if ((operand || endsInPostfix(tokens, i)) && !prefix && (newTerm || update)) return true;
    }
    if (v === '(' || v === '[' || v === '{') depth++;
    if (v === ')' || v === ']' || v === '}') depth--;
  }
  return false;
}

// The same parentheses and braces can appear in a generic constraint, a
// parameter initializer, a return type and the body. Consume complete groups
// in order; never resume a body search from inside one of them.
function typeArgumentEnd(tokens: Token[], match: Map<number, number>, start: number, limit: number): number {
  let depth = 1;
  for (let i = start + 1; i < limit; i++) {
    const v = tokens[i]!.value;
    if (v === '(' || v === '[' || v === '{') {
      const end = match.get(i);
      if (end === undefined || end >= limit) return -1;
      i = end;
    } else if (v === '<') depth++;
    else if (v === '>' && tokens[i - 1]!.value !== '=') {
      if (--depth === 0) return i;
    } else if (v === ';' || v === ')' || v === ']' || v === '}') return -1;
  }
  return -1;
}

// Only skip the parameter list of a callable initializer. Treating every
// angle-bracket pair as a type would hide a real comma in x < y, f = z > (a).
function initializerGenerics(tokens: Token[], match: Map<number, number>, from: number, end: number): number {
  let i = from;
  if (tokens[i]?.value === 'async') i++;
  const fn = tokens[i]?.value === 'function';
  if (fn) {
    i++;
    if (tokens[i]?.value === '*') i++;
    if (tokens[i]?.kind === 'ident') i++;
  }
  if (tokens[i]?.value !== '<') return -1;
  const close = typeArgumentEnd(tokens, match, i, end + 1);
  if (close < 0 || tokens[close + 1]?.value !== '(') return -1;
  const params = match.get(close + 1);
  if (params === undefined || params >= end) return -1;
  const next = tokens[params + 1]?.value;
  if (next === ':' || (fn ? next === '{' : next === '=' && tokens[params + 2]?.value === '>')) {
    return close;
  }
  return -1;
}

const TYPE_PREFIXES = new Set(['readonly', 'keyof', 'typeof', 'unique', 'abstract', 'new', 'infer', 'asserts']);

// Destructuring supplies no callable anchor, but can replace a known one.
// Visit binding positions only. Keys, computed expressions, defaults and
// type annotations are not declarations. Use a stack for nested patterns.
function noteBinding(tokens: Token[], match: Map<number, number>, start: number, note: (name: string) => void) {
  const pending = [start];
  while (pending.length) {
    const from = pending.pop()!;
    const first = tokens[from]!;
    if (first.kind === 'ident') { note(first.value); continue; }
    const end = match.get(from);
    if (end === undefined || (first.value !== '{' && first.value !== '[')) continue;
    for (let i = from + 1; i < end; i++) {
      if (tokens[i]!.value === ',') continue;
      if (tokens[i]!.value === '.') i += 3; // rest binding
      if (first.value === '{') {
        const key = tokens[i]?.value === '[' ? match.get(i) : i;
        if (key !== undefined && tokens[key + 1]?.value === ':') i = key + 2;
      }
      if (i >= end) break;
      const after = (match.get(i) ?? i) + 1;
      if (after === end || tokens[after]?.value === '=' || tokens[after]?.value === ',') pending.push(i);
      for (; i < end && tokens[i]!.value !== ','; i++) {
        if (tokens[i]!.value === '=') i = Math.max(i, initializerGenerics(tokens, match, i + 1, end));
        if (tokens[i]!.value === '<') {
          // A generic default may contain f<T, U, V>(). Do not hide a
          // second binding in "a < b, quota = c > (d)".
          const last = typeArgumentEnd(tokens, match, i, end);
          if (last > i && tokens[last + 1]?.value === '(' &&
              !tokens.slice(i, last).some(t => t.value === '=')) i = last;
        }
        const close = match.get(i);
        if (close !== undefined && close > i) i = close;
      }
    }
  }
}

function startsMember(token: Token, afterInitializer = false): boolean {
  return token.kind === 'ident' || token.kind === 'string' || token.kind === 'number' ||
    token.value === '@' || token.value === '#' ||
    (!afterInitializer && (token.value === '*' || token.value === '['));
}

// A semicolon-free field has no marker. Never borrow a later member's
// parameter list or initializer. get/set can introduce a multiline accessor.
function endsBareField(tokens: Token[], name: Token, afterName: number, i: number): boolean {
  const previous = tokens[i - 1]!;
  const current = tokens[i]!;
  if (current.line <= previous.line || !startsMember(current)) return false;
  if (i === afterName) return name.value !== 'get' && name.value !== 'set';
  if (previous.value === '>') return tokens[i - 2]?.value !== '=';
  return !CONTINUATION_END.has(previous.value) && !possibleContinuation(tokens, i) &&
    !TYPE_PREFIXES.has(previous.value) && previous.value !== 'is' && current.value !== 'extends';
}

/** Closing body brace, signature semicolon, or -1 when the boundary is unclear. */
function callableEnd(tokens: Token[], match: Map<number, number>, closeParen: number, limit: number): number {
  let i = closeParen + 1;
  const annotated = tokens[i]?.value === ':';
  if (annotated) i++;
  let needsType = annotated;
  while (i < limit) {
    const { kind, value: v } = tokens[i]!;
    if (v === ';') return i;
    if (v === '{' && !needsType) {
      const end = match.get(i);
      return end !== undefined && end < limit ? end : -1;
    }
    if (!annotated) return -1;
    if (v === '<') {
      const end = typeArgumentEnd(tokens, match, i, limit);
      if (end < 0) return -1;
      i = end + 1;
      continue;
    }
    if (v === '(' || v === '[' || v === '{') {
      if (v === '(' && !needsType && tokens[i - 1]?.value !== 'import') return -1;
      const end = match.get(i);
      if (end === undefined || end >= limit) return -1;
      needsType = false;
      i = end + 1;
      continue;
    }
    if (v === '=' && tokens[i + 1]?.value === '>') {
      needsType = true;
      i += 2;
      continue;
    }
    if (v === '|' || v === '&' || v === ':' || v === '?' || v === '.' || v === 'extends' || v === 'is') {
      needsType = true;
    } else if (needsType && (kind !== 'punct' || v === '-')) {
      needsType = TYPE_PREFIXES.has(v) || v === '-';
    } else return -1;
    i++;
  }
  return -1;
}

function extractJsSymbols(content: string): SymbolDescriptor[] {
  const tokens = lexJs(content);
  const match = matchBrackets(tokens);
  const scopes = declarationScopes(tokens, match);
  const symbols: SymbolDescriptor[] = [];
  const seen = new Set<string>();
  const declarations = new Set<string>();
  const ambiguous = new Set<string>();
  // A data field or initialized var can replace a method without containing
  // another function. Count the declaration, even when it has no own anchor.
  const noteDeclaration = (name: string) => {
    if (declarations.has(name)) ambiguous.add(name);
    declarations.add(name);
  };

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
    // A literal key can replace an ordinary member. Do not publish
    // arbitrary computed expressions as independent anchors.
    const noteLiteralKey = (pos: number) => {
      if (match.get(pos) === pos + 2 && tokens[pos + 1]!.kind === 'string') {
        noteDeclaration(className + '.' + tokens[pos + 1]!.value.slice(1, -1));
      }
    };
    let m = open + 1;
    members: while (m < close) {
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
        const next = tokens[m + 1]!;
        if (tokens[m]!.value !== 'static' && next.line > tokens[m]!.line && startsMember(next)) break;
        m++;
      }
      if (m < close && tokens[m]!.value === '*') m++;
      if (m >= close) break;

      let name: string | undefined;
      const nameToken = tokens[m]!;
      if (nameToken.kind === 'ident' || nameToken.kind === 'string' || nameToken.kind === 'number') {
        name = nameToken.kind === 'string' ? nameToken.value.slice(1, -1) : nameToken.value;
        m++;
        // "get field()" and "set field(v)" do not declare get()/set().
        // The old URI could also collide with a real method in the same class.
        // Never retarget it to another member or synthesize a property anchor.
        const next = tokens[m];
        if ((nameToken.value === 'get' || nameToken.value === 'set') && next &&
            (next.kind === 'ident' || next.kind === 'number' || next.kind === 'string' ||
             next.value === '[' || next.value === '#')) {
          ambiguous.add(className + '.' + name);
          if (next.kind === 'ident' || next.kind === 'string' || next.kind === 'number') {
            const property = next.kind === 'string' ? next.value.slice(1, -1) : next.value;
            noteDeclaration(className + '.' + property);
          } else if (next.value === '[') noteLiteralKey(m);
        }
      } else if (nameToken.value === '#' && tokens[m + 1]?.kind === 'ident') {
        // Private names are not public members with the same spelling.
        m += 2;
      } else if (nameToken.value === '[') {
        const closed = match.get(m);
        if (closed === undefined) { m++; continue; }
        noteLiteralKey(m);
        m = closed + 1;
      } else {
        m++;
        continue;
      }
      if (name) noteDeclaration(className + '.' + name);
      while (m < close && (tokens[m]!.value === '?' || tokens[m]!.value === '!')) m++;

      // Scan forward to the member kind marker at this level (skipping generic params).
      let j = m;
      while (j < close) {
        const v = tokens[j]!.value;
        if (endsBareField(tokens, nameToken, m, j)) {
          m = j;
          continue members;
        }
        if (v === '{' && tokens[m]?.value === ':') {
          const end = match.get(j);
          if (end === undefined || end >= close) return;
          j = end + 1;
          continue;
        }
        if (v === '<') {
          const end = typeArgumentEnd(tokens, match, j, close);
          if (end < 0) return;
          j = end + 1;
          continue;
        }
        if (v === '(' || v === '=' || v === ';' || v === '{' || v === '}') break;
        j++;
      }
      if (j >= close) break;

      const marker = tokens[j]!.value;
      if (marker === '(') {
        const closeParen = match.get(j);
        if (closeParen === undefined || closeParen >= close) return;
        const end = callableEnd(tokens, match, closeParen, close);
        if (end >= 0 && tokens[end]!.value === '}' && name) add(`${className}.${name}`, 'method', memberStart, end);
        m = (end >= 0 ? end : closeParen) + 1;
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
            && startsMember(tokens[k]!, true)
            && !continuesExpression(tokens, k)) {
            if (possibleContinuation(tokens, k)) {
              if (name) ambiguous.add(className + '.' + name);
              continue;
            }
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
    const blockVar = scopes[i] === 'block' && token.value === 'var';
    if ((scopes[i] !== 'file' && !blockVar) || token.kind !== 'ident') { i++; continue; }

    if (token.value === 'function') {
      const startTok = declarationPrefixStart(tokens, i);
      let j = i + 1;
      if (tokens[j]?.value === '*') j++;
      const nameToken = tokens[j];
      if (!nameToken || nameToken.kind !== 'ident') { i++; continue; }
      noteDeclaration(nameToken.value);
      let p = j + 1;
      if (tokens[p]?.value === '<') {
        const end = typeArgumentEnd(tokens, match, p, tokens.length);
        if (end < 0) { i++; continue; }
        p = end + 1;
      }
      if (tokens[p]?.value !== '(') { i++; continue; }
      const closeParen = match.get(p);
      if (closeParen === undefined) { i++; continue; }
      const end = callableEnd(tokens, match, closeParen, tokens.length);
      if (end >= 0 && tokens[end]!.value === '}') add(nameToken.value, 'function', startTok, end);
      i = (end >= 0 ? end : closeParen) + 1;
      continue;
    }

    if (token.value === 'class') {
      const startTok = declarationPrefixStart(tokens, i);
      const nameToken = tokens[i + 1];
      if (!nameToken || nameToken.kind !== 'ident') { i++; continue; }
      let open = -1;
      for (let k = i + 2; k < tokens.length; k++) {
        const v = tokens[k]!.value;
        if (v === '<' || v === '(' || v === '[') {
          // Constraints and mixin arguments may contain their own object literals.
          const end = v === '<' ? typeArgumentEnd(tokens, match, k, tokens.length) : match.get(k);
          if (end === undefined || end < 0) break;
          k = end;
          continue;
        }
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
      if (!nameToken || (nameToken.kind !== 'ident' && nameToken.value !== '{' && nameToken.value !== '[')) {
        i++; continue;
      }
      const loop = tokens[i - 1]?.value === '(' && (tokens[i - 2]?.value === 'for' ||
        (tokens[i - 2]?.value === 'await' && tokens[i - 3]?.value === 'for'));
      const separator = tokens[(match.get(i + 1) ?? i + 1) + 1]?.value;
      if (loop && (token.value !== 'var' || separator === 'of' || separator === 'in')) {
        // A var loop binding is assigned on each iteration. let/const
        // belong to the loop scope and never replace a module binding.
        if (token.value === 'var') noteBinding(tokens, match, i + 1, noteDeclaration);
        i = (match.get(i - 1) ?? i) + 1;
        continue;
      }
      let uncertain = false;
      const end = findStatementEnd(tokens, i, () => { uncertain = true; });
      // Locate each binding *before* looking for its initializer. In
      // "var spare, quota = fn" the first assignment belongs to quota.
      let binding = i + 1;
      let eq = -1;
      let initialized = false;
      for (let k = binding; k <= end; k++) {
        const value = tokens[k]!.value;
        if (value === '(' || value === '[' || value === '{') {
          const after = match.get(k);
          if (after === undefined || after > end) { uncertain = true; break; }
          k = after;
        } else if (!initialized && value === '<') {
          const after = typeArgumentEnd(tokens, match, k, end + 1);
          if (after < 0) { uncertain = true; break; }
          k = after;
        } else if (!initialized && value === '=' && tokens[k + 1]?.value !== '>') {
          noteBinding(tokens, match, binding, noteDeclaration);
          if (binding === i + 1) eq = k;
          else uncertain = true;
          initialized = true;
          k = Math.max(k, initializerGenerics(tokens, match, k + 1, end));
        } else if (value === ',' && k < end) {
          // Commas in a generic call can also appear at this depth.
          const next = tokens[k + 1]!;
          const last = next.kind === 'ident' ? k + 1 : match.get(k + 1);
          if (last === undefined || (initialized && tokens[last + 1]?.value !== '=' &&
              tokens[last + 1]?.value !== ':')) continue;
          binding = k + 1;
          initialized = false;
        }
      }
      if (!blockVar && nameToken.kind === 'ident' && eq >= 0 && containsArrowOrFunction(tokens, eq + 1, end)) {
        if (uncertain || uncertainInitializer(tokens, content, eq + 1, end)) ambiguous.add(nameToken.value);
        add(nameToken.value, 'function', startTok, end);
      }
      i = end + 1;
      continue;
    }

    i++;
  }
  return symbols.filter(symbol => !ambiguous.has(symbol.symbolPath)).sort((a, b) => a.startIndex - b.startIndex);
}

// V1 cannot tell which side of a restricted line break was reviewed. Prefix
// *both* sides of an affected slice with one LF (impossible at the start of
// a v1 slice). This introduces no searchable tokens. Never trim before hashing.
function canonicalSymbol(text: string, needsV2: boolean): string {
  return needsV2 ? '\n' + text : text;
}

function restrictedGap(tokens: Token[], index: number, update: boolean): boolean {
  const prev = tokens[index - 1]!;
  const token = tokens[index]!;
  if (prev.kind === 'ident' && tokens[index - 2]?.value !== '.') {
    switch (prev.value) {
      case 'break':
      case 'continue':
        return token.kind === 'ident';
      case 'return':
      case 'throw':
      case 'yield':
        return token.value !== ';' && token.value !== '}' && token.value !== ':';
      case 'async':
        return token.kind === 'ident' || token.value === '(' || token.value === '*';
    }
  }
  // An update before a line break may be postfix. After a break it cannot be.
  return update && (prev.kind !== 'punct' || prev.value === ')' || prev.value === ']');
}

export function normalizeJsCode(raw: string): string {
  const tokens = lexJs(raw);
  const parts: string[] = [];
  let needsV2 = false;
  let assertionEnd = -1;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    const next = tokens[i + 1];
    const sameSigns = (token.value === '+' || token.value === '-') && next?.value === token.value;
    const update = sameSigns && next!.start === token.end;
    // V1 also collapsed "x++ + y" and "x + ++y". Preserve contiguous pairs
    // without changing the lexer consumed by the symbol boundary scanner.
    if (sameSigns) needsV2 = true;
    if (i > 0) {
      // In TS, x!++ followed by y updates x. A line break before the
      // assertion or the update can make ++y a separate expression.
      // Preserve each gap, including a break inside a chain of assertions.
      const prev = tokens[i - 1]!;
      if (token.value === '!' && (prev.kind === 'ident' || prev.value === ')' || prev.value === ']')) {
        let j = i + 1;
        while (tokens[j]?.value === '!') j++;
        const sign = tokens[j];
        if ((sign?.value === '+' || sign?.value === '-') &&
            tokens[j + 1]?.value === sign.value && tokens[j + 1]!.start === sign.end) assertionEnd = j;
      }
      const restricted = i <= assertionEnd || restrictedGap(tokens, i, update);
      if (restricted) needsV2 = true;
      const lineBreak = restricted && /[\r\n\u2028\u2029]/.test(raw.slice(tokens[i - 1]!.end, token.start));
      parts.push(lineBreak ? '\n' : ' ');
    }
    parts.push(token.value);
    if (update) parts.push(tokens[++i]!.value);
  }
  // Both variants had the same v2 text. Invalidate either old observation
  // using a second leading LF only on slices with these assertion gaps.
  return assertionEnd >= 0 ? '\n\n' + parts.join('') : canonicalSymbol(parts.join(''), needsV2);
}

/* ---------------------------------------------------------------------------
 * Python symbol extraction and normalization
 * ------------------------------------------------------------------------- */

type PythonQuote = '"' | "'" | '"""' | "'''";

interface PyLineInfo {
  indent: number;
  startsStatement: boolean;
  codeText: string; // no comments, literal bodies or leading whitespace
  normalized: string; // leading code indentation accounted for separately
  startsInLiteral: boolean;
}

// The boundary scanner and normalizer must agree on quote state. Whitespace
// before the closing delimiter of a multiline string is literal data.
function analyzePythonLines(content: string): PyLineInfo[] {
  const result: PyLineInfo[] = [];
  let quote: PythonQuote | null = null;
  let parenDepth = 0;
  let continuedLine = false;
  for (const raw of content.replace(/\r\n?/g, '\n').split('\n')) {
    const startsInLiteral: boolean = quote !== null;
    const leading: string = startsInLiteral ? '' : /^[ \t]*/.exec(raw)![0];
    let indent = 0;
    for (const c of leading) indent += c === '\t' ? 8 - indent % 8 : 1;
    const atBoundary = !startsInLiteral && parenDepth === 0 && !continuedLine;
    let codeText = '';
    let normalized = '';
    let pendingSpace = false;
    let i: number = leading.length;
    while (i < raw.length) {
      const c = raw[i]!;
      if (quote) {
        if (c === '\\') {
          normalized += raw.slice(i, i + 2);
          i += 2;
        } else if (raw.startsWith(quote, i)) {
          normalized += quote;
          i += quote.length;
          quote = null;
        } else {
          normalized += c;
          i++;
        }
        continue;
      }
      if (c === '#') break;
      if (c === ' ' || c === '\t') {
        pendingSpace = true;
        i++;
        continue;
      }
      if (pendingSpace) {
        codeText += ' ';
        normalized += ' ';
        pendingSpace = false;
      }
      if (c === "'" || c === '"') {
        quote = raw.startsWith('"""', i) ? '"""' : raw.startsWith("'''", i) ? "'''" : c;
        normalized += quote;
        codeText += '""';
        i += quote.length;
        continue;
      }
      if (c === '(' || c === '[' || c === '{') parenDepth++;
      else if (c === ')' || c === ']' || c === '}') parenDepth = Math.max(0, parenDepth - 1);
      codeText += c;
      normalized += c;
      i++;
    }
    // Only a final unpaired backslash can extend a short string over a newline.
    if (quote?.length === 1 && i <= raw.length) quote = null;
    continuedLine = !quote && codeText.endsWith('\\');
    result.push({
      indent, codeText, normalized, startsInLiteral,
      startsStatement: atBoundary && codeText.length > 0,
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
  // Descriptors locate slices in the caller's input, including CRLF.
  const offsets = [0];
  for (const eol of content.matchAll(/\r\n?|\n/g)) offsets.push(eol.index + eol[0].length);
  const headers: PyHeader[] = [];
  const defRegex = /^\s*(async\s+def|def)\s+([A-Za-z_]\w*)\s*\(/;
  const classRegex = /^\s*class\s+([A-Za-z_]\w*)\b/;

  for (let i = 0; i < lines.length; i++) {
    const info = lines[i]!;
    if (!info.startsStatement) continue;
    const defMatch = defRegex.exec(info.codeText);
    const classMatch = classRegex.exec(info.codeText);
    if (!defMatch && !classMatch) continue;
    const kind: 'def' | 'class' = classMatch ? 'class' : 'def';
    const name = classMatch ? classMatch[1]! : defMatch![2]!;
    let startLineIndex = i;
    // A decorator is one logical statement. Walk past its continuations
    // and interleaved comments, stopping at the first unrelated statement.
    for (let d = i - 1; d >= 0; d--) {
      const prev = lines[d]!;
      if (!prev.startsStatement) continue;
      if (prev.indent !== info.indent || !prev.codeText.trimStart().startsWith('@')) break;
      startLineIndex = d;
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
    symbols.push({
      symbolPath: header.symbolPath,
      kind: header.kind === 'class' ? 'class' : header.parentClass ? 'method' : 'function',
      startIndex: offsets[startLine]!,
      endIndex: offsets[endLine + 1] ?? content.length,
      startLine: startLine + 1,
      endLine: endLine + 1,
    });
  }
  return symbols.sort((a, b) => a.startIndex - b.startIndex);
}

export function normalizePythonCode(raw: string): string {
  const lines = analyzePythonLines(raw).filter((line) => line.startsInLiteral || line.normalized);
  if (lines.length === 0) return '';
  let minIndent = Infinity;
  let multiline = false;
  const levels = new Set<number>();
  for (const line of lines) {
    if (line.startsInLiteral) multiline = true;
    else minIndent = Math.min(minIndent, line.indent);
    if (line.startsStatement) levels.add(line.indent);
  }
  const normalized = lines.map((line) => line.startsInLiteral
    ? line.normalized
    : ' '.repeat(line.indent - minIndent) + line.normalized).join('\n');
  // V1's fixed four spaces per tab could collapse a nested suite into its
  // parent. Recheck nested suites even when the current file uses only spaces.
  return canonicalSymbol(normalized, multiline || levels.size > 2);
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
