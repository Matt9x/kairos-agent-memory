'use strict';
// Post-run unit controls only. The real Guard reads an inert editor buffer.
// No editor, process server, job queue, credential or generated expression is run.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const home = path.resolve(__dirname, '../../integrations/vscode');
for (const [name, hash] of [
  ['guarded.cjs', '390abc99951a68426c38027809a2ea075543b32d6a4b2aaa34b64f049d05c092'],
  ['assistant.cjs', '7544cd5b7d2e6b5f256a1fe25d004e87997feb14d4a15a35fd9be13b6e7c063a'],
]) {
  assert.equal(createHash('sha256').update(fs.readFileSync(path.join(home, name))).digest('hex'), hash);
}
const { Guard } = require(path.join(home, 'guarded.cjs'));

async function check(t, repeat) {
  const { key, sourceId, flags, signature, old, keep, swap, variables } = t;
  const binding = { key, sourceId, owner:'fixed', mode:'binding' };
  const evidence = { sourceId, signature };
  const selection = { isEqual:other => other === selection };
  const file = fs.realpathSync.native(t.buffer);
  const document = { uri:{fsPath:file}, version:1, getText:() => t.placeholder };
  const window = { activeTextEditor:{document, selection} };
  let allowed = true;
  const host = {
    epoch:1, binding:() => binding, clean:() => allowed,
    validSelection:async() => ({owner:'fixed'}),
    fetch:async() => ({...binding, status:'eligible', flags, evidence, example:old}),
    call:async op => {
      assert.equal(op, 'guardCurrent');
      return {status:'current', revision:'a'.repeat(64), evidence};
    },
    // The Python side has already checked each of these three contracts.
    validCall:async (id,code) => id === key && [old, keep, swap].includes(code),
  };
  const guard = new Guard(host, window, binding, variables, repeat);
  const packet = await guard.open();
  const isOld = repeat && !flags.length;
  assert.equal(packet?.status, isOld ? 'eligible' : 'current');
  if (isOld) {
    assert.equal(packet.example, old);
    assert.equal(packet.evidence, undefined);
  } else {
    assert.equal(packet.evidence.signature, signature);
    assert.equal(packet.example, undefined);
  }
  assert.deepEqual(await guard.validate(packet, keep), {ok:true});
  assert.deepEqual(await guard.validate(packet, swap),
    isOld ? {ok:false,reason:'ROLE_CONFLICT'} : {ok:true});
  // A matching string cannot re-authorize a stale packet.
  allowed = false;
  assert.deepEqual(await guard.validate(packet, keep), {ok:false,reason:'CONTEXT_CHANGED'});
  return isOld;
}

async function main() {
  const cases = JSON.parse(fs.readFileSync(0,'utf8'));
  assert.equal(cases.length,16);
  assert.equal(new Set(cases.map(t => t.key)).size,16);
  let old = 0;
  for (const subject of cases) {
    if (await check(subject,true)) old++;
    assert.equal(await check(subject,false), false);
  }
  assert.equal(old,10);
  console.log(JSON.stringify({owners:cases.length,protectedRoleSwapsBlocked:old,
    signaturesAfterDefaultFlag:cases.length-old,adaptWithNoProtectedMapping:cases.length,
    staleContextRefused:2*cases.length}));
}
main().catch(() => {
  process.stderr.write('Role guard unit control mismatch.\n');
  process.exitCode = 1;
});
