import { deploymentIds, deploymentWalkthrough, scope } from './project-memory.mjs';
import { createFloorReader } from './source-floor.mjs';

// Synthetic generations. Revocation changes the view, not approval's v1 label.
const [[, before], [, revoked]] = deploymentWalkthrough();
const { relationshipId } = scope;
const old = { relationshipId, generation: 7, snapshot: before };
const current = { relationshipId, generation: 8, snapshot: revoked };
const reader = createFloorReader({ relationshipId, generation: 7, origin: 'independent' });
const restored = createFloorReader({ relationshipId, generation: 7, origin: 'same_store' });

// Isolate the source view: both index generations offer the same ranked IDs.
// The index label is diagnostic only. It cannot advance the source floor.
const hits = deploymentIds.map(claimId => ({ metadata: { claimId } }));
function observe(read, index, view) {
  return { index, source: view.generation, ...read(view, hits, { ...scope, limit: 2, candidateBudget: 2 }) };
}
const rows = [
  observe(reader, 7, current),
  observe(reader, 8, old),
  observe(reader, 8, current),
  observe(restored, 7, old),
  observe(createFloorReader(), 7, old),
];

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(rows, null, 2));
} else {
  console.log('Index | View | Floor | Memory read');
  for (const { index, source, minimum, ranked, reason } of rows) {
    const context = ranked ? ranked.items.map(item => item.statement).join(' ') : 'Withheld: ' + reason;
    console.log(`  ${index}   |   ${source}  |   ${minimum ?? '-'}   | ${context}`);
  }
}
