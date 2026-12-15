import {
  deploymentIds, deploymentWalkthrough, rankedIds as portIds, recall, scope, walkthrough,
} from '../project-memory.mjs';
import { filterEligibleClaimIds } from '../../src/features/memory/memoryCore.mjs';

const scenarios = {
  port: { generate: walkthrough, rankedIds: portIds },
  approval: { generate: deploymentWalkthrough, rankedIds: deploymentIds },
};

// Resume the selected generator once per action. Never infer eligibility from
// the stored status or from the current position in the walkthrough.
export function* session(scenario = 'port') {
  if (!Object.hasOwn(scenarios, scenario)) throw new Error('Unknown memory scenario');
  const { generate, rankedIds } = scenarios[scenario];
  for (const [step, snapshot] of generate()) {
    const eligible = filterEligibleClaimIds(snapshot, { ...scope, ids: rankedIds });
    const context = recall(snapshot, rankedIds, scope);
    yield { step, snapshot, scope, rankedIds, eligible, context };
  }
}
