/**
 * Optional developer-side advisor. TypeScript stays in devDependencies.
 * The compiler sees exactly one caller-supplied text, with no file system,
 * resolution, lib files, plugins, emit or evaluation.
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { tryParseSourceId, isIgnoredPath, buildSymbolSourceId } from '../src/code-provenance/sourceUri.js';
import { builtinSymbolExtractor, isJavaScriptLike } from '../src/code-provenance/symbolResolver.js';
import { resolveSource } from '../src/code-provenance/resolver.js';
import type { SourceDependencySuggestions } from '../src/code-provenance/sourceSuggestions.js';

type Advice = SourceDependencySuggestions;
type Reason = Extract<Advice, { status: 'abstained' }>['reason'];
const abstain = (reason: Reason): Advice => ({ status: 'abstained', suggestedSourceIds: [], reason });

export interface DirectCall {
  sourceId: string;
  callerLine: number;
  callLines: number[];
  helperLine: number;
}

export interface CallInspection {
  advice: Advice;
  calls?: DirectCall[];
  skipped?: boolean;
}

function analyze(path: string, text: string, trace: boolean): Map<string, CallInspection> {
  const results = new Map<string, CallInspection>();
  const fileName = '/source.' + path.split('.').at(-1);
  const file = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const program = ts.createProgram([fileName], {
    allowJs: true, noLib: true, noResolve: true, types: [], typeRoots: [],
    noEmit: true, target: ts.ScriptTarget.Latest, module: ts.ModuleKind.ESNext,
  }, {
    getSourceFile: name => name === fileName ? file : undefined,
    getDefaultLibFileName: () => '/unused.d.ts', writeFile: () => { throw new Error('No emit'); },
    getCurrentDirectory: () => '/', getCanonicalFileName: name => name,
    getNewLine: () => '\n', useCaseSensitiveFileNames: () => true,
    fileExists: name => name === fileName, readFile: name => name === fileName ? text : undefined,
  });
  if (program.getSyntacticDiagnostics(file).length) return results;
  const checker = program.getTypeChecker();
  const declarations = new Map<ts.Symbol, ts.FunctionDeclaration>();
  const supported = new Map(builtinSymbolExtractor.extractSymbols(path, text)
    .filter(symbol => symbol.kind === 'function').map(symbol => [symbol.symbolPath, symbol]));
  const aligned = (fn: ts.FunctionDeclaration) => {
    const anchor = supported.get(fn.name!.text);
    return anchor?.startIndex === fn.getStart(file) && anchor.endIndex === fn.end;
  };
  const line = (node: ts.Node) => file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
  for (const fn of file.statements) {
    if (!ts.isFunctionDeclaration(fn) || !fn.name || !fn.body || !supported.has(fn.name.text)) continue;
    const symbol = checker.getSymbolAtLocation(fn.name);
    if (!symbol || symbol.declarations?.length !== 1) {
      results.set(fn.name.text, { advice: abstain('ambiguous-binding') });
      continue;
    }
    declarations.set(symbol, fn);
  }

  const written = new Set<ts.Symbol>();
  const redeclared = new Set<string>();
  function flagName(name: ts.BindingName): void {
    if (ts.isIdentifier(name)) redeclared.add(name.text);
    else for (const item of name.elements) if (ts.isBindingElement(item)) flagName(item.name);
  }
  let dynamic = false;
  function inspectWrites(node: ts.Node) {
    if (ts.isWithStatement(node)) dynamic = true;
    if (ts.isCallExpression(node)) {
      let callee: ts.Expression = node.expression;
      while (trace && (ts.isParenthesizedExpression(callee) || ts.isNonNullExpression(callee) ||
        ts.isAsExpression(callee) || ts.isTypeAssertionExpression(callee))) callee = callee.expression;
      if (ts.isIdentifier(callee) && callee.text === 'eval') dynamic = true;
    }
    // On syntactically valid files a second declaration can have a different
    // checker symbol, including a hoisted var initializer replacing a function.
    if (trace && ts.isVariableDeclaration(node) && ts.isVariableDeclarationList(node.parent)) {
      const list = node.parent;
      if ((ts.isVariableStatement(list.parent) && list.parent.parent === file) ||
          (!(list.flags & ts.NodeFlags.BlockScoped) && !ts.findAncestor(list, ts.isFunctionLike))) {
        flagName(node.name);
      }
    }
    let target: ts.Node | undefined;
    if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) target = node.left;
    else if (ts.isForInStatement(node) || ts.isForOfStatement(node)) target = node.initializer;
    else if (ts.isPostfixUnaryExpression(node) || (ts.isPrefixUnaryExpression(node) &&
        (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken))) {
      target = node.operand;
    }
    if (target) {
      // Conservative even for destructuring and writes through properties.
      const mark = (item: ts.Node) => {
        if (ts.isIdentifier(item)) {
          const ref = checker.getSymbolAtLocation(item);
          if (ref) written.add(ref);
          if (ts.isShorthandPropertyAssignment(item.parent)) {
            const value = checker.getShorthandAssignmentValueSymbol(item.parent);
            if (value) written.add(value);
          }
        }
        ts.forEachChild(item, mark);
      };
      mark(target);
    }
    ts.forEachChild(node, inspectWrites);
  }
  inspectWrites(file);
  for (const [symbol, fn] of declarations) {
    const name = fn.name!.text;
    if (dynamic || written.has(symbol) || redeclared.has(name)) {
      results.set(name, { advice: abstain('ambiguous-binding') });
      continue;
    }
    const suggestions = new Set<string>();
    const calls = trace ? new Map<string, DirectCall>() : undefined;
    let unresolved = false;
    let skipped = false;
    function visit(node: ts.Node) {
      // A nested function need not run when its enclosing function runs.
      if (ts.isFunctionLike(node) || (trace && ts.isClassLike(node))) {
        skipped = true;
        return;
      }
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        const ref = ts.isIdentifier(callee) ? checker.getSymbolAtLocation(callee) : undefined;
        const target = ref && declarations.get(ref);
        if (!ref || !target || written.has(ref) || redeclared.has(target.name!.text)
          || ref === symbol || node.questionDotToken) unresolved = true;
        else {
          const sourceId = buildSymbolSourceId(path, target.name!.text);
          suggestions.add(sourceId);
          if (calls) {
            // A target name alone does not prove the production resolver binds
            // the same declaration (for instance, a named function expression).
            if (!aligned(fn) || !aligned(target)) skipped = true;
            else {
              const edge = calls.get(sourceId) ?? {
                sourceId, callerLine: line(fn), callLines: [], helperLine: line(target),
              };
              const site = line(callee);
              if (edge.callLines.at(-1) !== site) edge.callLines.push(site);
              calls.set(sourceId, edge);
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    }
    // Parameter and destructuring defaults run before the body. Report their
    // direct calls in the opt-in guide only. Ignore parameter types and decorators.
    if (trace) {
      for (const parameter of fn.parameters) {
        if (!ts.isIdentifier(parameter.name)) visit(parameter.name);
        if (parameter.initializer) visit(parameter.initializer);
      }
    }
    visit(fn.body!);
    const advice: Advice = suggestions.size
      ? { status: 'suggested', suggestedSourceIds: [...suggestions].sort() }
      : unresolved ? abstain('unresolved-call') : { status: 'none', suggestedSourceIds: [] };
    results.set(name, calls ? { advice, calls: [...calls.values()], skipped: unresolved || skipped } : { advice });
  }
  return results;
}

/** A one-file cache, scoped to this advisor instance. No persistent or cross-workspace cache. */
export function createCompilerInspection(trace = true) {
  let last: { path: string; content: string; results: Map<string, CallInspection> } | undefined;
  const reject = (reason: Reason): CallInspection => ({ advice: abstain(reason) });
  return (sourceId: string, content: string): CallInspection => {
    const parsed = tryParseSourceId(sourceId);
    if (!parsed || parsed.level !== 'symbol' || !parsed.symbolPath ||
        isIgnoredPath(parsed.relpath) || typeof content !== 'string' || !content.trim()) return reject('invalid-source');
    if (!isJavaScriptLike(parsed.relpath)) return reject('unsupported-language');
    if (parsed.symbolPath.includes('.')) return reject('unsupported-symbol');
    if (!last || last.path !== parsed.relpath || last.content !== content) {
      try {
        last = { path: parsed.relpath, content, results: analyze(parsed.relpath, content, trace) };
      } catch {
        last = undefined;
        return reject('unsupported-expression');
      }
    }
    return structuredClone(last.results.get(parsed.symbolPath) ?? reject('unsupported-symbol'));
  };
}

export function createCompilerAdvisor() {
  const inspect = createCompilerInspection(false);
  return (sourceId: string, content: string): Advice => inspect(sourceId, content).advice;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , repoRoot, sourceId] = process.argv;
  const parsed = tryParseSourceId(sourceId);
  if (!repoRoot || parsed?.level !== 'symbol' || !isJavaScriptLike(parsed.relpath) || isIgnoredPath(parsed.relpath)) {
    throw new Error('Expected an authorized repository root and JS/TS symbol URI');
  }
  const file = resolveSource('file:' + parsed.relpath, { repoRoot: resolve(repoRoot) });
  if (!file) throw new Error('Cannot read this source');
  const result = createCompilerAdvisor()(sourceId, file.content);
  console.log(JSON.stringify({ partial: true, authority: 'suggestion-only', ...result }));
}
