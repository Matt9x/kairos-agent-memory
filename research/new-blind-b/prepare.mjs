// Public files contain opaque question IDs, old coordinates, hashes and blank forms.
// Private term prompts and verified texts are written only beneath the ignored cache.
import assert from 'node:assert/strict';
import { resolve, join } from 'node:path';
import { readFileSync } from 'node:fs';
import { compiler, oldIndex, here, privateDir, safeFile, serialize, sha, save, pairFor, parse, question } from './old.mjs';
import { blank } from './schema.mjs';

const [oldRoot, flag] = process.argv.slice(2);
assert.ok(oldRoot && (flag === '--initialize' || flag === undefined), 'Supply the private old directory');
const ts = await compiler();
const {items, starter} = oldIndex();
const coordinates = new Map(), prompts = new Map(), owners = new Map();
const groups = new Map();
for (const item of items) {
  const identifier = item.u.slot + '\0' + item.u.path;
  if (!groups.has(identifier)) groups.set(identifier, []);
  groups.get(identifier).push(item);
}
for (const group of groups.values()) {
  const {u, owner, notice} = group[0];
  const file = safeFile(oldRoot, u.slot + '/' + u.path, u.fileSha256);
  const model = parse(ts, u.path, file);
  if (!owners.has(owner)) {
    const license = safeFile(oldRoot, u.slot + '/' + notice.path, notice.sha256);
    save(join(privateDir, 'notices', notice.sha256 + '.txt'), license);
    owners.set(owner, notice.sha256);
  }
  save(join(privateDir, 'sources', u.fileSha256 + '.txt'), file);
  for (const item of group) {
    assert.equal(item.u.fileSha256, u.fileSha256);
    const {caller, subject} = pairFor(item, model);
    coordinates.set(item.id, {id:item.id, owner, sha256:u.fileSha256, line:caller.line, column:caller.column});
    prompts.set(item.id, { id:item.id, target:subject.name, prompt:question(ts,subject.node,item.u.expected) });
  }
}
const terms = { schema:'kairos/lexical-b-private-prompts/1', cards:items.map(item => prompts.get(item.id)) };
const privateTerms = serialize(terms);
save(join(privateDir,'prompts.json'), privateTerms);
const body = {
  schema:'kairos/lexical-b-questions/1', promptsSha256:sha(privateTerms), starter,
  notices:Object.fromEntries(owners), questions:items.map(item => coordinates.get(item.id)),
};
const index = {...body, digest:sha(serialize(body))};
const outputs = {'index.json':index, 'starter.blank.json':blank(index,'starter'), 'full.blank.json':blank(index,'full')};
for (const [name, object] of Object.entries(outputs)) {
  const data = serialize(object);
  if (flag === '--initialize') save(join(here,'forms',name), data);
  assert.equal(sha(readFileSync(join(here,'forms',name))), sha(data), 'Registered public output drift: '+name);
  save(join(privateDir,name),data);
}
console.log(JSON.stringify({ schema:index.schema, starter:starter.length, full:index.questions.length,
  owners:owners.size, distinctSourceFiles:new Set(index.questions.map(q => q.sha256)).size, index:index.digest }));
