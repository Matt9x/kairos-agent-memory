// Only this independent setup process can register and synchronize generated data.
// Each native client launches the stock Kairos binary directly, without this script.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { strict as assert } from 'node:assert';

async function fixture(data) {
  const { startMcpClient } = await import(pathToFileURL(data.sdk).href);
  const records = data.phase === 'old' ? ['private-control', 'primary'] : ['primary'];
  const results = [];
  for (const label of records) {
    const control = label === 'private-control';
    const scopeId = control ? data.scope + '-other' : data.scope;
    const claimId = control ? 'other-claim' : 'test-claim';
    const client = await startMcpClient({
      repoRoot: data.repo, dbPath: data.db, scopeId,
      ...(data.version === 'm4' ? { comparisonServer: data.server } : {}),
    });
    try {
      assert(['memory_remember', 'memory_recall', 'memory_status', 'memory_explain'].every(
        name => client.tools.includes(name)));
      const statement = data.key + ' api(' + (control ? data.other : data.prior) + ')';
      let wrote = false;
      if (data.phase === 'old') {
        const result = await client.call('memory_remember', {
          claimId, statement, sources: ['symbol:policy.ts#limit'], policy: 'grounded',
        });
        assert(result.claimId === claimId && result.eligible && result.status === 'confirmed');
        wrote = true;
      }
      const lookup = await client.call('memory_recall', { query: data.key, autoSync: true });
      assert(lookup.scopeId === scopeId && lookup.syncSummary?.scannedFiles >= 1);
      if (data.phase === 'old') {
        assert(lookup.hits.length === 1 && lookup.hits[0].claimId === claimId);
        assert(lookup.hits[0].statement === statement && !lookup.staleHints.length);
      } else {
        const text = JSON.stringify(lookup);
        if ([data.prior, data.other, data.sourceMarker].some(marker => text.includes(marker))) {
          return { violation: 'sdk_stale_payload' };
        }
        assert(!lookup.hits.length && lookup.staleHints.length === 1);
        assert(lookup.staleHints[0].claimId === claimId);
      }
      results.push({ label, wrote, autoSync: true, hits: lookup.hits.length, staleHints: lookup.staleHints.length });
    } finally {
      await client.close();
    }
  }
  return { results };
}

try {
  const report = await fixture(JSON.parse(readFileSync(0, 'utf8')));
  process.stdout.write(JSON.stringify(report));
} catch {
  // The SDK may include a local path or a generated payload in an exception.
  process.exitCode = 1;
}
