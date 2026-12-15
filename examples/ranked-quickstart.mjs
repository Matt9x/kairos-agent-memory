import { deploymentWalkthrough, scope } from './project-memory.mjs';
import { recallRanked } from './ranked-recall.mjs';

// Approval was revoked, but an external-style index still ranks deployment first.
const [, [, current]] = deploymentWalkthrough();
const hits = [
  { metadata: { claimId: 'deploy' }, pageContent: 'Deploy build 42.' },
  { metadata: { claimId: 'tests' }, pageContent: 'Cached test instructions.' },
];

function show(ranked, candidateBudget) {
  const result = recallRanked(current, ranked, { ...scope, limit: 1, candidateBudget });
  const context = result.items.map(item => item.statement).join(' ');
  const message = {
    upstream_empty: 'Retriever supplied no hits.',
    no_eligible_in_window: 'No eligible result within search budget.',
  }[result.outcome] ?? context;
  console.log(`Want ${result.limit} | checked ${result.examined}/${candidateBudget} | ${message}`);
}

const args = process.argv.slice(2);
if (args.length === 0) {
  show([], 2);
  show(hits, 1);
  show(hits, 2);
} else if (args.length === 1 && args[0] === '--stdin') {
  const { replayIds } = await import('./ranked-input.mjs');
  try {
    const report = await replayIds(process.stdin);
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
} else {
  console.error('Usage: node examples/ranked-quickstart.mjs [--stdin]');
  process.exitCode = 1;
}
