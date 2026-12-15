import { createHash } from 'node:crypto';
import { session } from './visual/playback.mjs';
import { rankFrame, relevanceFrame } from './visual/rank.mjs';
import { readReplay, replayCode } from './visual/replay.mjs';

function replay({ scenario, step, leading, budget }) {
  if (scenario === 'rank') return rankFrame(leading, budget);
  if (scenario === 'relevance') return relevanceFrame(leading, budget);
  let index = 0;
  for (const frame of session(scenario)) {
    if (++index === step) return frame;
  }
  throw new Error('Replay step missing from the fixture');
}

const args = process.argv.slice(2);
const [code] = args;
const target = readReplay(code);
// The page opens its first frame for an unknown fragment. A comparison
// must instead reject anything that does not round-trip to the exact code.
if (args.length !== 1 || replayCode(target.scenario, target) !== code) {
  console.error('Usage: node examples/replay-code.mjs "<replay-code>"');
  process.exitCode = 1;
} else {
  const trace = replay(target);
  const traceSHA256 = createHash('sha256').update(JSON.stringify(trace)).digest('hex');
  console.log(JSON.stringify({ code, traceSHA256, trace }, null, 2));
}
