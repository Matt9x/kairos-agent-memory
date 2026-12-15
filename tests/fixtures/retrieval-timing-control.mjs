// Fabricated readings for testing the receipt and exit behavior only.
import { assertTiming, recordTiming } from '../../evaluation/retrieval-timing.mjs';

const readings = {
  fast: [12, 45],
  slow: [321.25, 45],
  searchEdge: [300, 45],
  rebuildEdge: [12, 30000],
  invalid: [NaN, 45],
};
const [p95Ms, rebuildMs] = readings[process.argv[2]];
const normal = { p95Ms: 12, rebuildMs: 45 };
const scales = [1000, 10000, 50000].map(size => ({
  size, lexical: normal, 'device-dense': normal,
  union: size === 50000 ? { p95Ms, rebuildMs } : normal,
}));
const report = { caseTags: Array.from({ length: 16 }, (_, i) => 'control-' + i), iterations: 3, scales };
assertTiming(recordTiming(report, 'control'));
