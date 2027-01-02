// Old-only inspection helper. Reads neither the plans nor any current revision.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { resolve, relative, sep, isAbsolute } from 'node:path';

const [index, oldRoot, selected] = process.argv.slice(2);
const blind = JSON.parse(readFileSync(index, 'utf8'));
assert.equal(blind.schema, 'kairos/m6-js-old-only-v1');
if (!selected) {
  console.log(JSON.stringify(blind.units.map(({ id, package: name, oldVersion, kind }) => ({ id, name, oldVersion, kind }))));
} else {
  const item = blind.units.find(u => u.id === selected);
  assert.ok(item, 'Unknown review unit');
  assert.ok(Number.isSafeInteger(item.slot) && item.slot >= 0);
  const root = realpathSync(oldRoot);
  function verify({ path, sha256 }) {
    assert.ok(/^[A-Za-z0-9@_.\/-]+$/.test(path) && path.split('/').every(s => s && !s.startsWith('.')));
    const file = realpathSync(resolve(root, String(item.slot), path));
    const rel = relative(root, file);
    assert.ok(!isAbsolute(rel) && rel.split(sep)[0] === String(item.slot));
    const raw = readFileSync(file);
    assert.equal(createHash('sha256').update(raw).digest('hex'), sha256, 'Source changed');
    return path;
  }
  verify(item.notice);
  const path = verify(item);
  const question = item.call
    ? 'Does this caller still contain a direct bare call with that helper name, with the same declared helper slot shape?'
    : 'Does this top-level function still have the same name and declared slot shape?';
  console.log(JSON.stringify({
    id: item.id, package: item.package, version: item.oldVersion, fileWithinOldRoot: item.slot + '/' + path,
    declaration: item.declaration, call: item.call, question, expected: item.expected,
    slots: ['binding', 'optional', 'rest', 'hasInitializer'],
    instruction: 'Inspect the old file as text. Independently record the minimal supporting declaration(s) by start line and column, whole file, or abstention. Do not run the source.',
  }, null, 2));
}
