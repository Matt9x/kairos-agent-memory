/** Developer-only JS/TS review. Never opens a store or signs off on a claim. */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { resolveSource } from '../src/code-provenance/resolver.js';
import { isIgnoredPath, tryParseSourceId } from '../src/code-provenance/sourceUri.js';
import { isJavaScriptLike } from '../src/code-provenance/symbolResolver.js';
import { createCompilerInspection, type CallInspection, type DirectCall } from './compiler-suggestions.js';

type Selection =
  | { status: 'suggested'; reason: 'direct-call'; suggestedSourceIds: [string]; evidence: DirectCall }
  | { status: 'abstained'; reason: string; suggestedSourceIds: [] };

function select({ advice, calls = [], skipped }: CallInspection, helper?: string): Selection {
  const reject = (reason: string): Selection => ({ status: 'abstained', reason, suggestedSourceIds: [] });
  if (advice.status === 'abstained') return reject(advice.reason);
  if (advice.status === 'none') return reject(skipped ? 'no-supported-call' : 'no-direct-call');
  if (helper === undefined) return reject(calls.length ? 'choose-helper' : 'anchor-mismatch');
  if (!/^[A-Za-z_$\p{L}][\w$\p{L}\p{N}]*$/u.test(helper)) return reject('invalid-helper');
  const matches = (id: string) => id.endsWith('#' + helper);
  const edge = calls.find(call => matches(call.sourceId));
  if (!edge) return reject(advice.suggestedSourceIds.some(matches) ? 'anchor-mismatch' : 'not-a-direct-helper');
  return { status: 'suggested', reason: 'direct-call', suggestedSourceIds: [edge.sourceId], evidence: edge };
}

/** The helper must come from an explicit question. No ranking, selection or implicit defaults. */
export function createDirectReviewAdvisor() {
  const inspect = createCompilerInspection();
  return (callerId: string, content: string, helper: string): Selection =>
    select(inspect(callerId, content), helper);
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('Invalid baseline review or source');
}

function safeId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 2_000 &&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);
}

// Input is a projection supplied by the reviewer, not proof of identity or freshness.
// Never reprint the stamp, action list, statement, or arbitrary fields from stdin.
function baseline(input: unknown, callerId: string) {
  const review = input as Record<string, unknown> | null;
  check(review?.ok === true && review.mode === 'review' && safeId(review.claimId));
  check(typeof review.reviewId === 'string' && /^review-v1-[0-9a-f]{64}$/.test(review.reviewId));
  check(review.status === 'confirmed' || review.status === 'candidate' || review.status === 'needs_review');
  const evidence = review.evidence as Record<string, unknown> | null;
  check(evidence && Array.isArray(evidence.added) && !evidence.added.length &&
    Array.isArray(evidence.removed) && !evidence.removed.length);
  const current = evidence.required;
  check(Array.isArray(current) && current.includes(callerId) && new Set(current).size === current.length);
  check(current.every(id => safeId(id) && tryParseSourceId(id)?.raw === id));
  return { claimId: review.claimId, currentSourceIds: [...current] as string[] };
}

/** Only an explicit, resolved choice yields a draft. Existing bindings are never dropped. */
export function guideReview(input: unknown, callerId: string, content: string, helper?: string) {
  const current = baseline(input, callerId);
  const inspection = createCompilerInspection()(callerId, content);
  const selection = select(inspection, helper);
  const candidates = (inspection.calls ?? []).map(call => ({
    ...call, bound: current.currentSourceIds.includes(call.sourceId),
  }));
  const added = selection.suggestedSourceIds.filter(id => !current.currentSourceIds.includes(id));
  const proposal = selection.status === 'suggested'
    ? { required: [...current.currentSourceIds, ...added], added, removed: [] }
    : null;
  return {
    authority: 'suggestion-only', partial: true, basis: 'supplied-review', ...current, callerId,
    candidates, skippedCalls: inspection.skipped ?? false,
    selection, proposal, requiresNewReview: true,
  };
}

function summary(guide: ReturnType<typeof guideReview>): string {
  const lines = [
    'Review ' + guide.claimId + ' (supplied snapshot, partial static analysis)',
    'Current bindings from that review',
    ...guide.currentSourceIds.map(id => '  ' + id),
    'Direct calls in ' + guide.callerId,
  ];
  for (const edge of guide.candidates) {
    lines.push('  Caller line ' + edge.callerLine + ' -> call lines ' + edge.callLines.join(', ') +
      ' -> ' + edge.sourceId + ' line ' + edge.helperLine + (edge.bound ? ' (already bound)' : ''));
  }
  if (guide.skippedCalls) lines.push('Some calls or contexts were skipped. Check them separately.');
  if (guide.proposal) {
    lines.push('Selected by name for review only. The call resolves to this declaration.',
      'Keep all existing sources. Add ' + (guide.proposal.added.join(', ') || 'none (already bound)') + '.',
      'Sources for a fresh review', ...guide.proposal.required.map(id => '  ' + id),
      'Check every source and restate the claim. Start a new review before any protected refresh.');
  } else if (guide.selection.reason === 'choose-helper') {
    lines.push('No helper selected. Choose --helper NAME only if the claim depends on that call.');
  } else {
    lines.push('No proposal (' + guide.selection.reason + '). Check the source manually.');
  }
  lines.push('This guide does not verify the claim or change memory.');
  return lines.join('\n');
}

const usage = 'Usage: guide:compiler --repo DIR --caller symbol:FILE#FUNCTION [--helper NAME] [--json]\n' +
  'Pipe in JSON from reconcile review without --source. This tool cannot refresh a claim.';

async function main() {
  const { values } = parseArgs({ options: {
    repo: { type: 'string', multiple: true }, caller: { type: 'string', multiple: true },
    helper: { type: 'string', multiple: true }, json: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (values.help) return console.log(usage);
  check(values.repo?.length === 1 && values.repo[0] && values.caller?.length === 1 &&
    (values.helper?.length ?? 0) <= 1 && !process.stdin.isTTY);
  const caller = values.caller[0]!;
  const parsed = tryParseSourceId(caller);
  check(parsed?.level === 'symbol' && !isIgnoredPath(parsed.relpath) && isJavaScriptLike(parsed.relpath));
  let raw = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    raw += chunk;
    check(raw.length <= 1_000_000);
  }
  const input: unknown = JSON.parse(raw.replace(/^\uFEFF/, ''));
  baseline(input, caller);
  const read = () => resolveSource('file:' + parsed.relpath, { repoRoot: resolve(values.repo![0]!) });
  const file = read();
  check(file);
  const guide = guideReview(input, caller, file.content, values.helper?.[0]);
  check(read()?.content === file.content);
  console.log(values.json ? JSON.stringify(guide) : summary(guide));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(() => {
    console.error('Cannot prepare a suggestion. Check the baseline, the current source and the arguments.\n' + usage);
    process.exitCode = 1;
  });
}
