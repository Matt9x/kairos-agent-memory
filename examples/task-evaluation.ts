import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const REQUIRED_ARMS = ['none', 'version', 'm4', 'review'];
const KINDS = ['synthetic', 'internal-agent', 'external-agent'] as const;
const FLAGS = ['delivered', 'adopted', 'misused', 'passed'] as const;
const COSTS = ['toolCalls', 'tokens', 'latencyMs'] as const;
const LABELS = ['kind', 'repo', 'task', 'arm', 'client', 'model', 'budget'] as const;
const FIELDS = new Set<string>([...LABELS, 'seed', ...FLAGS, ...COSTS]);
const MIN_REPOS = 20;
const RESAMPLES = 2000;

type Kind = typeof KINDS[number];
type Flag = typeof FLAGS[number];
type Cost = typeof COSTS[number];
export type TaskRecord = Record<typeof LABELS[number], string> & {
  kind: Kind;
  seed: string | number;
} & Record<Flag, boolean | null> & Record<Cost, number | null>;
type Pair = Map<string, TaskRecord>;

class InputError extends Error {}
function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new InputError(message);
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function label(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 200
    && value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value);
}

function parseRecord(row: unknown, index: number): TaskRecord {
  const message = 'Invalid task record ' + (index + 1);
  check(object(row) && Object.keys(row).length === FIELDS.size
    && Object.keys(row).every((field) => FIELDS.has(field)), message + ' fields');
  for (const field of LABELS) check(label(row[field]), message + ' ' + field);
  check(KINDS.some((kind) => kind === row.kind), message + ' kind');
  check(label(row.seed) || Number.isSafeInteger(row.seed), message + ' seed');
  check(/^[a-zA-Z][\w-]*$/.test(String(row.arm)), message + ' arm');
  for (const field of FLAGS) {
    check(row[field] === null || typeof row[field] === 'boolean', message + ' ' + field);
  }
  for (const field of COSTS) {
    const value = row[field];
    check(value === null || (typeof value === 'number' && value >= 0 && value <= Number.MAX_SAFE_INTEGER
      && (field === 'latencyMs' || Number.isSafeInteger(value))), message + ' ' + field);
  }
  check(row.arm !== 'none' || ![row.delivered, row.adopted, row.misused].includes(true), message + ' none');
  check(row.delivered !== false || (row.adopted !== true && row.misused !== true), message + ' delivery');
  check(row.adopted !== false || row.misused !== true, message + ' adoption');
  return row as TaskRecord;
}

function rate(rows: TaskRecord[], field: Flag) {
  const known = rows.filter((row) => row[field] !== null).length;
  const yes = rows.filter((row) => row[field] === true).length;
  return { yes, known, unknown: rows.length - known, rate: known ? yes / known : null };
}

function sum(values: number[]): number {
  return values.reduce((a, b) => a + b, 0);
}

function quantile(sorted: number[], probability: number): number | null {
  return sorted.length ? sorted[Math.ceil(probability * sorted.length) - 1]! : null;
}

function describe(rows: TaskRecord[], pairs: number) {
  const passed = rate(rows, 'passed');
  const costs = (field: 'tokens' | 'toolCalls') => {
    const values = rows.map((row) => row[field]).filter((value) => value !== null);
    const total = values.length === pairs ? sum(values) : null;
    check(total === null || Number.isSafeInteger(total), 'Cost total exceeds safe integer range');
    // Count all attempts, including failures, in the numerator.
    const perSuccess = total !== null && passed.known === pairs && passed.yes > 0 ? total / passed.yes : null;
    return { known: values.length, unknown: rows.length - values.length, total, perSuccess };
  };
  const ms = rows.map((row) => row.latencyMs).filter((x) => x !== null).sort((a, b) => a - b);
  return {
    observed: rows.length, missing: pairs - rows.length,
    delivered: rate(rows, 'delivered'), adopted: rate(rows, 'adopted'),
    adoptedGivenDelivery: rate(rows.filter((row) => row.delivered === true), 'adopted'),
    misused: rate(rows, 'misused'), passed,
    tokens: costs('tokens'), toolCalls: costs('toolCalls'),
    latencyMs: { known: ms.length, unknown: rows.length - ms.length, p50: quantile(ms, 0.5), p95: quantile(ms, 0.95) },
  };
}

// Resample whole repositories. Every repository contributes one mean paired
// difference, independent of how many tasks or seeds it contributed.
function bootstrap95(means: number[]): [number, number] {
  let state = 0x6b616972;
  const samples: number[] = [];
  for (let i = 0; i < RESAMPLES; i++) {
    let total = 0;
    for (let j = 0; j < means.length; j++) {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      total += means[Math.floor((state >>> 0) / 2 ** 32 * means.length)]!;
    }
    samples.push(total / means.length);
  }
  samples.sort((a, b) => a - b);
  return [quantile(samples, 0.025)!, quantile(samples, 0.975)!];
}

function contrast(complete: Pair[], allPairs: number, baseline: string, kind: Kind, field: Flag | Cost) {
  const groups = new Map<string, number[]>();
  let pairs = 0;
  for (const set of complete) {
    const review = set.get('review')!;
    const control = set.get(baseline);
    if (!control || review[field] === null || control[field] === null) continue;
    const values = groups.get(review.repo) ?? [];
    values.push(Number(review[field]) - Number(control[field]));
    groups.set(review.repo, values);
    pairs++;
  }
  const means = [...groups.values()].map((values) => sum(values) / values.length);
  const delta = means.length ? sum(means) / means.length : null;
  const canEstimate = kind !== 'synthetic' && pairs === allPairs && means.length >= MIN_REPOS
    && means.some((mean) => mean !== means[0]);
  return {
    pairs, excluded: allPairs - pairs, repositories: means.length, delta,
    ci95: canEstimate ? bootstrap95(means) : null,
  };
}

function summarize(sets: Pair[]) {
  const rows = sets.flatMap((pair) => [...pair.values()]);
  const { kind, client, model, budget } = rows[0]!;
  const complete = sets.filter((pair) => REQUIRED_ARMS.every((arm) => pair.has(arm)));
  const extras = [...new Set(rows.map((row) => row.arm).filter((arm) => !REQUIRED_ARMS.includes(arm)))].sort();
  const names = [...REQUIRED_ARMS, ...extras];
  const arms = Object.fromEntries(names.map((name) => [name, describe(rows.filter((row) => row.arm === name), sets.length)]));
  const reviewMinus = Object.fromEntries(names.filter((name) => name !== 'review').map((name) => {
    const difference = (metric: Flag | Cost) => contrast(complete, sets.length, name, kind, metric);
    const baseline = arms[name]!.tokens.perSuccess;
    const review = arms.review!.tokens.perSuccess;
    const tokenSavingPerSuccessFraction = complete.length === sets.length && baseline !== null
      && baseline > 0 && review !== null ? (baseline - review) / baseline : null;
    return [name, {
      passed: difference('passed'), misused: difference('misused'), tokens: difference('tokens'),
      toolCalls: difference('toolCalls'), latencyMs: difference('latencyMs'), tokenSavingPerSuccessFraction,
    }];
  }));
  return {
    kind, client, model, budget, pairs: sets.length, completePairs: complete.length,
    repositories: new Set(rows.map((row) => row.repo)).size, arms, reviewMinus,
  };
}

/** Aggregate only caller-supplied, de-identified outcomes. Never adjudicate a release gate. */
export function evaluateTasks(input: unknown) {
  check(object(input) && Object.keys(input).length === 1 && Array.isArray(input.records)
    && input.records.length > 0, 'Expected a nonempty records array');
  const paired = new Map<string, Pair>();
  for (const [index, item] of input.records.entries()) {
    const row = parseRecord(item, index);
    const key = JSON.stringify([row.kind, row.client, row.model, row.repo, row.task, String(row.seed)]);
    const pair = paired.get(key) ?? new Map<string, TaskRecord>();
    check(!pair.has(row.arm), 'Duplicate arm in task pair');
    for (const other of pair.values()) check(row.budget === other.budget, 'Budget mismatch in task pair');
    pair.set(row.arm, row);
    paired.set(key, pair);
  }
  // Sort identities before resampling so input order cannot alter an interval.
  const strata = new Map<string, Pair[]>();
  for (const id of [...paired.keys()].sort()) {
    const pair = paired.get(id)!;
    const row = [...pair.values()][0]!;
    const key = JSON.stringify([row.kind, row.client, row.model, row.budget]);
    const sets = strata.get(key) ?? [];
    sets.push(pair);
    strata.set(key, sets);
  }
  return {
    schema: 'kairos-task-evaluation/1', gate: 'not-assessed', records: input.records.length,
    interval: { method: 'paired-repository-percentile-bootstrap', resamples: RESAMPLES, minRepositories: MIN_REPOS },
    strata: [...strata.values()].map(summarize),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    check(process.argv.length === 3, 'Usage: task-evaluation.js <records.json>');
    const raw = readFileSync(process.argv[2]!, 'utf8').replace(/^\uFEFF/, '');
    console.log(JSON.stringify(evaluateTasks(JSON.parse(raw)), null, 2));
  } catch (error) {
    // A parser or filesystem error can contain excerpts or a private path.
    console.error(error instanceof InputError ? error.message : 'Could not read task records JSON');
    process.exitCode = 1;
  }
}
