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

function analyze(path: string, text: string): Map<string, Advice> {
  const results = new Map<string, Advice>();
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
  const supported = new Set(builtinSymbolExtractor.extractSymbols(path, text)
    .filter(symbol => symbol.kind === 'function').map(symbol => symbol.symbolPath));
  for (const fn of file.statements) {
    if (!ts.isFunctionDeclaration(fn) || !fn.name || !fn.body || !supported.has(fn.name.text)) continue;
    const symbol = checker.getSymbolAtLocation(fn.name);
    if (!symbol || symbol.declarations?.length !== 1) {
      results.set(fn.name.text, abstain('ambiguous-binding'));
      continue;
    }
    declarations.set(symbol, fn);
  }

  const written = new Set<ts.Symbol>();
  let dynamic = false;
  function inspectWrites(node: ts.Node) {
    if (ts.isWithStatement(node) || (ts.isCallExpression(node) && ts.isIdentifier(node.expression)
      && node.expression.text === 'eval')) dynamic = true;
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
    if (dynamic || written.has(symbol)) {
      results.set(name, abstain('ambiguous-binding'));
      continue;
    }
    const suggestions = new Set<string>();
    let unresolved = false;
    function visit(node: ts.Node) {
      // A nested function need not run when its enclosing function runs.
      if (ts.isFunctionLike(node)) return;
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        const ref = ts.isIdentifier(callee) ? checker.getSymbolAtLocation(callee) : undefined;
        const target = ref && declarations.get(ref);
        if (!ref || !target || written.has(ref) || ref === symbol || node.questionDotToken) unresolved = true;
        else suggestions.add(buildSymbolSourceId(path, target.name!.text));
      }
      ts.forEachChild(node, visit);
    }
    visit(fn.body!);
    results.set(name, suggestions.size
      ? { status: 'suggested', suggestedSourceIds: [...suggestions].sort() }
      : unresolved ? abstain('unresolved-call') : { status: 'none', suggestedSourceIds: [] });
  }
  return results;
}

/** A one-file cache, scoped to this advisor instance. No persistent or cross-workspace cache. */
export function createCompilerAdvisor() {
  let last: { path: string; content: string; results: Map<string, Advice> } | undefined;
  return (sourceId: string, content: string): Advice => {
    const parsed = tryParseSourceId(sourceId);
    if (!parsed || parsed.level !== 'symbol' || !parsed.symbolPath ||
        isIgnoredPath(parsed.relpath) || typeof content !== 'string' || !content.trim()) return abstain('invalid-source');
    if (!isJavaScriptLike(parsed.relpath)) return abstain('unsupported-language');
    if (parsed.symbolPath.includes('.')) return abstain('unsupported-symbol');
    if (!last || last.path !== parsed.relpath || last.content !== content) {
      try {
        last = { path: parsed.relpath, content, results: analyze(parsed.relpath, content) };
      } catch {
        last = undefined;
        return abstain('unsupported-expression');
      }
    }
    return structuredClone(last.results.get(parsed.symbolPath) ?? abstain('unsupported-symbol'));
  };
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
