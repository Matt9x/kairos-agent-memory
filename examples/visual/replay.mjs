// Only fixed, public examples have codes. No parsing into arbitrary step
// counts, decoding a URL, or loading state supplied by the fragment.
const scenes = new Map();
for (const [scenario, count] of [['port', 5], ['approval', 6]]) {
  for (let step = 1; step <= count; step++) {
    scenes.set(`#${scenario}/${step}`, { scenario, step });
  }
}
for (const budget of [3, 6]) {
  for (const leading of [0, 3, 5, 6]) {
    scenes.set(`#rank/${leading}/${budget}`, { scenario: 'rank', leading, budget });
  }
  scenes.set(`#empty/${budget}`, { scenario: 'rank', leading: 'empty', budget });
}
const paired = [['front', 3], ['spread', 3], ['spread', 6], ['front', 6]];
paired.forEach(([leading, budget], index) => {
  scenes.set(`#relevance/${index + 1}`, { scenario: 'relevance', leading, budget });
});

export function readReplay(fragment) {
  return { ...(scenes.get(fragment) ?? scenes.get('#port/1')) };
}

export function replayCode(scenario, { step, leading, budget }) {
  for (const [code, state] of scenes) {
    if (state.scenario === scenario && state.step === step
        && state.leading === leading && state.budget === budget) return code;
  }
  throw new RangeError('No replay code for this example');
}
