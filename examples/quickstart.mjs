import { rankedIds, recall, scope, walkthrough } from './project-memory.mjs';

// Deliberately reuse the same ranked IDs, even after the service guide changes.
for (const [step, state] of walkthrough()) {
  const { status, sources: [historical] } = state.claims[0];
  const version = state.sources[0].sourceVersion;
  const context = recall(state, rankedIds, scope).join(' ');
  console.log([
    step.padEnd(14), status.padEnd(12),
    `ref ${historical.sourceVersion} / source ${version}`, context,
  ].join(' | '));
}
