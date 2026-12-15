import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { recallRanked } from './ranked-recall.mjs';

// Only these three names in the demo's own private directory. Never use a
// claim, a search hit or a saved source ID as a path.
const names = ['tests.txt', 'style.txt', 'port.txt'];

function nextVersion(previous, id, digest) {
  if (previous === undefined) return 1; // first import only
  const last = previous?.[id];
  const validHash = last?.sha256 === null
    || (typeof last?.sha256 === 'string' && /^[a-f0-9]{64}$/.test(last.sha256));
  if (!validHash || !Number.isSafeInteger(last.version) || last.version < 1) {
    throw new Error('Missing or invalid observation for ' + id);
  }
  if (last.sha256 === digest) return last.version;
  if (last.version === Number.MAX_SAFE_INTEGER) throw new Error('Version exhausted for ' + id);
  return last.version + 1;
}

export function scan(directory, relationshipId, previous) {
  // A missing name in a successful listing means deletion in this controlled,
  // single-writer fixture. If the directory or a listed file cannot be read,
  // reject the entire scan, even on ENOENT. Never publish partial revisions.
  const listing = new Map(readdirSync(directory, { withFileTypes: true }).map(item => [item.name, item]));
  const revisions = {};
  const sources = [];
  for (const id of names) {
    const file = listing.get(id);
    if (file && !file.isFile()) throw new Error('Cannot verify non-file source: ' + id);
    const bytes = file ? readFileSync(join(directory, id)) : undefined;
    const sha256 = bytes === undefined ? null : createHash('sha256').update(bytes).digest('hex');
    // The host counts observed changes, including disappearance and return.
    // Keep the counter while absent, but do not supply a missing source to Kairos.
    const version = nextVersion(previous, id, sha256);
    revisions[id] = { version, sha256 };
    if (bytes !== undefined) {
      sources.push({ id, relationshipId, content: bytes.toString('utf8'),
        sourceVersion: 'v' + version, sourceDigest: sha256, visibility: 'active' });
    }
  }
  return { revisions, sources };
}

// Private child entry point: the parent supplies only the previous observations.
// Recover the same historical claims and hit order from disk on every invocation.
if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === '--fixture-reader') {
  const previous = JSON.parse(readFileSync(0, 'utf8'));
  const { claims, relationships, hits, options } = JSON.parse(readFileSync('selection.json', 'utf8'));
  const { revisions, sources } = scan('.', options.relationshipId, previous);
  const ranked = recallRanked({ claims, relationships, sources }, hits, options);
  console.log(JSON.stringify({ revisions, ranked }));
}
