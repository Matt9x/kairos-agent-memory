import { buildSymbolSourceId, isIgnoredPath, tryParseSourceId } from './sourceUri.js';
import { builtinSymbolExtractor, normalizeJsCode } from './symbolResolver.js';

export type SourceSuggestionReason =
  | 'invalid-source'
  | 'unsupported-language'
  | 'unsupported-symbol'
  | 'unsupported-expression'
  | 'ambiguous-binding'
  | 'unresolved-call'
  | 'recursive-call';

export type SourceDependencySuggestions =
  | { status: 'suggested' | 'none'; suggestedSourceIds: string[]; reason?: never }
  | { status: 'abstained'; suggestedSourceIds: []; reason: SourceSuggestionReason };

function abstain(reason: SourceSuggestionReason): SourceDependencySuggestions {
  return { status: 'abstained', suggestedSourceIds: [], reason };
}

// Match the built-in lexer's canonical token spacing. Restrict the caller to
// one return statement so local declarations, nested scopes and later
// statements cannot masquerade as the evidence behind its return value.
const DECLARATION = /^(?:export )?(?:default )?(?:async )?function ([A-Za-z_$][\w$]*) \( /;
const PARAMETER = /^([A-Za-z_$][\w$]*)(?: \?)?(?: : [A-Za-z_$][\w$]*)?$/;
const BODY = /^([^(){}]*)\) (?:: [\w$]+ )?\{ return ([^;{}\r\n]+?)(?: ;)? \}$/;
const CALL = /^([A-Za-z_$][\w$]*) \( ([^()]*)\)$/;
const LITERAL = /^(?:\d+(?:\.\d+)?|true|false|null)$/;

function commaList(text: string): string[] {
  return text.trim() ? text.split(',').map((item) => item.trim()) : [];
}

// A binding referenced as a value (including an assignment target), repeated
// declaration, or other use outside our small grammar makes the match uncertain.
// Conservative abstentions are intentional, even on an unrelated mention.
function unambiguousBindings(content: string, names: Set<string>): boolean {
  const words = normalizeJsCode(content).trim().split(/\s+/);
  const declarations = new Set<string>();
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    if (word === 'eval' || word === 'with') return false;
    if (!names.has(word)) continue;
    if (words[i + 1] !== '(') return false;
    if (words[i - 1] === 'function') {
      // The lexical resolver also sees some named function expressions.
      // Only trust a declaration after a clear statement boundary.
      let j = i - 2;
      if (words[j] === 'async') j--;
      if (words[j] === 'default') j--;
      if (words[j] === 'export') j--;
      if (j >= 0 && words[j] !== ';' && words[j] !== '}') return false;
      if (declarations.has(word)) return false;
      declarations.add(word);
    }
  }
  return declarations.size === names.size;
}

/**
 * Suggest additional anchors from an already authorized, in-memory file.
 * No reads, writes, execution, recursive expansion or eligibility decisions.
 * Callers must review each suggestion and explicitly choose any new sources.
 */
export function suggestSourceDependencies(sourceId: string, content: string): SourceDependencySuggestions {
  const parsed = tryParseSourceId(sourceId);
  if (!parsed || isIgnoredPath(parsed.relpath) || typeof content !== 'string' || !content.trim()) {
    return abstain('invalid-source');
  }
  if (parsed.level !== 'symbol' || !parsed.symbolPath || parsed.symbolPath.includes('.')) {
    return abstain('unsupported-symbol');
  }
  if (!/\.[cm]?[jt]s$/i.test(parsed.relpath)) return abstain('unsupported-language');

  const symbols = builtinSymbolExtractor.extractSymbols(parsed.relpath, content);
  const functions = new Map(symbols.filter((symbol) => symbol.kind === 'function')
    .map((symbol) => [symbol.symbolPath, symbol]));
  const target = functions.get(parsed.symbolPath);
  if (!target) return abstain('unsupported-symbol');
  const text = normalizeJsCode(content.slice(target.startIndex, target.endIndex)).trim();
  const header = DECLARATION.exec(text);
  if (header?.[1] !== target.symbolPath) return abstain('unsupported-symbol');
  const body = BODY.exec(text.slice(header[0].length));
  if (!body) return abstain('unsupported-expression');

  const parameters = new Set<string>();
  for (const parameter of commaList(body[1]!)) {
    const name = PARAMETER.exec(parameter)?.[1];
    if (!name || parameters.has(name)) return abstain('ambiguous-binding');
    parameters.add(name);
  }
  const simpleValue = (value: string) => LITERAL.test(value) || parameters.has(value);
  const calls = new Set<string>();
  for (const term of body[2]!.split(/ [+*/%-] /)) {
    if (simpleValue(term)) continue;
    const call = CALL.exec(term);
    if (!call || !commaList(call[2]!).every(simpleValue)) return abstain('unsupported-expression');
    const callee = call[1]!;
    if (callee === target.symbolPath) return abstain('recursive-call');
    if (parameters.has(callee)) return abstain('ambiguous-binding');
    if (calls.has(callee)) continue;
    const helper = functions.get(callee);
    if (!helper) return abstain('unresolved-call');
    const helperText = normalizeJsCode(content.slice(helper.startIndex, helper.endIndex)).trim();
    if (DECLARATION.exec(helperText)?.[1] !== callee) return abstain('unresolved-call');
    calls.add(callee);
  }
  if (!unambiguousBindings(content, new Set([target.symbolPath, ...calls]))) return abstain('ambiguous-binding');
  if (!calls.size) return { status: 'none', suggestedSourceIds: [] };
  return {
    status: 'suggested',
    suggestedSourceIds: [...calls].map((name) => buildSymbolSourceId(parsed.relpath, name)),
  };
}
