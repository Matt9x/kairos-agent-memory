import assert from 'node:assert/strict';

function summarize(rows) {
  const stats = { samples: rows.length };
  const round = value => Number(value.toFixed(3));
  for (const key of Object.keys(rows[0])) {
    const values = rows.map(row => row[key]).sort((a, b) => a - b);
    const percentile = p => round(values[Math.ceil(p * values.length) - 1]);
    const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
    const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1);
    stats[key] = {
      min: round(values[0]), p50: percentile(0.5), p95: percentile(0.95), max: percentile(1),
      mean: round(mean), sd: round(Math.sqrt(variance)),
    };
    if (key === 'delta') stats.hiddenFaster = values.filter(value => value < 0).length;
  }
  return stats;
}

export function report(label, samples) {
  assert.equal(samples.length, 5 + 100 + 50, 'check the scale workload before interpreting these groups');
  console.log(label, JSON.stringify({
    node: process.version, sqlite: process.versions.sqlite,
    unique: summarize(samples.slice(5, 105)),
    group: summarize(samples.slice(105)),
  }));
}
