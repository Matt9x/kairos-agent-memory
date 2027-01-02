'use strict';
// VS Code extensionTestsPath entry point. Run only with a fresh isolated profile.
const vscode = require('vscode');
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { isDeepStrictEqual } = require('node:util');

const { workspace: ws, window: win } = vscode;
const extensionId = 'kairos-local.kairos-call-memory';
const key = 'mapper_guard';
const sourceId = 'symbol:demo/policy.py#quota';
const example = 'quota(local_batch, limit=legacy_count)';
const current = 'quota(local_batch, cap=legacy_count)';
const oldSource = 'def quota(items, *, limit):\n    return items[:limit]\n';
const newSource = 'def quota(items, *, cap):\n    return items[:cap]\n';
const consumer = 'def adapt(local_batch, legacy_count):\n    other(local_batch)\n    return ' + example + '\n';
const replacement = 'def another_task(data):\n    return len(data)\n';

function ensure(value) {
  if (!value) throw Error('CHECK_FAILED');
}

function location() {
  ensure(!vscode.env.remoteName && ws.workspaceFolders?.length === 1);
  const uri = ws.workspaceFolders[0].uri;
  ensure(uri.scheme === 'file' && path.basename(uri.fsPath) === 'fixture');
  const root = fs.realpathSync.native(uri.fsPath);
  ensure(!fs.lstatSync(uri.fsPath).isSymbolicLink() && path.relative(root, uri.fsPath) === '');
  ensure(path.basename(root) === 'fixture' && fs.statSync(root).isDirectory());
  const parent = path.dirname(root);
  const file = path.join(parent, 'control.json');
  ensure(fs.lstatSync(file).isFile() && fs.statSync(file).size <= 1024 * 1024);
  const control = JSON.parse(fs.readFileSync(file, 'utf8'));
  ensure(control.phase === 'guards' && path.isAbsolute(control.node) && path.isAbsolute(control.python));
  const out = path.join(parent, 'session-guards.json');
  ensure(!fs.existsSync(out));
  return { root, control, out };
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(condition) {
  const end = performance.now() + 15000;
  do {
    if (await condition()) return;
    await delay(35);
  } while (performance.now() < end);
  throw Error('GUARD_TIMEOUT');
}

async function show(uri) {
  const doc = await ws.openTextDocument(uri);
  const ed = await win.showTextDocument(doc, { preview: false, preserveFocus: false });
  ensure(win.activeTextEditor === ed && ed.document === doc && doc.languageId === 'python');
  return ed;
}

async function title(doc) {
  const entries = await vscode.commands.executeCommand('vscode.executeCodeLensProvider', doc.uri, 10);
  return entries?.find(item => item.command?.command === 'kairos.show')?.command.title;
}

async function exercise({ root, control }, check) {
  const extension = vscode.extensions.getExtension(extensionId);
  let api;
  await check('trusted-local-test-host', async () => {
    ensure(ws.isTrusted && extension);
    api = await extension.activate();
    ensure(extension.isActive && api?.version === 1 && api.test);
    ensure(typeof api.onDidInvalidate === 'function' && typeof api.onDidDeliver === 'function');
  });
  const demo = path.join(root, 'demo');
  const mapper = vscode.Uri.file(path.join(demo, 'mapper.py'));
  const other = vscode.Uri.file(path.join(demo, 'other.py'));
  const source = vscode.Uri.file(path.join(demo, 'policy.py'));
  const create = (uri, text) => {
    ensure(path.relative(demo, path.dirname(uri.fsPath)) === '' && path.relative(demo, fs.realpathSync.native(demo)) === '');
    fs.writeFileSync(uri.fsPath, text, { flag: 'wx' });
  };
  const events = [];
  let invalidated = 0;
  let violation = false;
  let editor;
  let policy;
  const disposables = [
    api.onDidInvalidate(value => {
      if (value !== undefined) violation = true;
      invalidated++;
    }),
    api.onDidDeliver(event => {
      const active = win.activeTextEditor?.document;
      const p = event.packet;
      if (!active || event.document !== active.uri.toString() || event.version !== active.version ||
          !api.test.active() || !api.test.isBound() || p.key !== key ||
          (p.status !== 'eligible' && Object.hasOwn(p, 'example')) ||
          (p.status === 'paused' && p.evidence) ||
          (p.status === 'changed' && JSON.stringify(p).includes('legacy_count')) ||
          ((active.isDirty || policy?.isDirty) && p.status !== 'paused')) violation = true;
      events.push(event);
    }),
  ];
  const waitPacket = async (from, status) => {
    const find = () => events.slice(from).find(e => e.document === mapper.toString() &&
      e.version === editor.document.version && e.packet.status === status);
    await until(() => violation || find());
    ensure(!violation);
    return find().packet;
  };
  async function detached() {
    ensure(!api.test.isBound() && await api.contextForActiveEditor() === undefined);
    await until(async () => !await title(win.activeTextEditor.document));
  }
  try {
    await check('disabled-by-default', async () => {
      ensure(!api.test.active() && !api.test.pid());
      fs.mkdirSync(demo); // exclusive, never append to an existing fixture
      create(mapper, consumer);
      create(source, oldSource);
      create(other, '# kairos: ' + key + '\ndef unrelated(): return 0\n');
      editor = await show(mapper);
      await detached();
    });
    await check('opt-in-and-automatic-delivery', async () => {
      await api.test.configure(control.node, control.python);
      ensure(api.test.active() && api.test.pid() && !api.test.isBound());
      const offset = editor.document.getText().indexOf(example);
      ensure(offset >= 0);
      editor.selection = new vscode.Selection(editor.document.positionAt(offset),
        editor.document.positionAt(offset + example.length));
      const start = events.length;
      await api.test.remember({ key, sourceId, example: editor.document.getText(editor.selection) });
      const p = await waitPacket(start, 'eligible');
      ensure(p.example === example && Object.isFrozen(p));
      await until(async () => (await title(editor.document))?.includes(example));
    });
    await check('switch-invalidates-and-marker-does-not-enroll', async () => {
      const start = invalidated;
      await show(other);
      await until(() => invalidated > start);
      await detached();
      ensure(!events.some(e => e.document === other.toString()));
    });
    await check('subscriber-pull-does-not-republish', async () => {
      let pending = false, reentered = false, complete = false, failed = false;
      const listener = api.onDidDeliver(event => {
        if (event.document !== mapper.toString() || event.packet.status !== 'eligible') return;
        // A reentrant implementation would keep invoking listeners. Stop on the first recurrence.
        if (pending) { reentered = true; return; }
        if (complete || failed) return;
        pending = true;
        api.contextForActiveEditor().then(p => {
          if (p) {
            complete = isDeepStrictEqual(p, event.packet);
            failed = !complete;
          }
        }, () => { failed = true; }).finally(() => { pending = false; });
      });
      try {
        editor = await show(mapper);
        await until(() => complete || failed || reentered);
        ensure(complete && !failed && !reentered);
        const previous = events.length;
        ensure((await api.contextForActiveEditor())?.example === example);
        ensure(events.length === previous);
      } finally { listener.dispose(); }
    });
    await check('cancel-before-model-keeps-selection-and-file', async () => {
      const workflow = require(path.join(extension.extensionPath, 'workflow.cjs'));
      const doc = editor.document;
      const text = doc.getText(), version = doc.version;
      const offset = text.indexOf(example);
      ensure(offset >= 0);
      editor.selection = new vscode.Selection(doc.positionAt(offset), doc.positionAt(offset + example.length));
      const before = editor.selection;
      let asked = 0, approved = 0;
      const packet = await api.contextForActiveEditor();
      const result = await workflow.draft(vscode, api, {
        packet, editor, range: before, format: 'call',
        task: { key, symbol: 'quota', request: 'Keep the limit.', variables: ['local_batch', 'legacy_count'] },
        model: 'qwen2.5-coder:7b', port: 0, seed: 30101,
        authorize: async () => { asked++; return false; },
        approve: async () => { approved++; return false; },
      });
      ensure(asked === 1 && approved === 0 && result.cancelled && !result.applied && !result.requestHash);
      ensure(!doc.isDirty && doc.version === version && doc.getText() === text && editor.selection.isEqual(before));
      ensure(fs.readFileSync(mapper.fsPath, 'utf8') === consumer);
    });
    await check('unrelated-call-partial-and-definition-never-reach-authorization', async () => {
      const workflow = require(path.join(extension.extensionPath, 'workflow.cjs'));
      const doc = editor.document, original = editor.selection;
      let asked = 0;
      for (const selected of ['other(local_batch)', 'adapt(local_batch, legacy_count)', 'uota(local_batch, limit=legacy_count)']) {
        const at = doc.getText().indexOf(selected);
        ensure(at >= 0);
        const range = editor.selection = new vscode.Selection(doc.positionAt(at),doc.positionAt(at+selected.length));
        try {
          await workflow.draft(vscode,api,{editor, range, task:{key},packet:await api.contextForActiveEditor(),
            authorize:async()=>{asked++;return false;}});
          ensure(false);
        } catch (error) { ensure(error.message === 'SELECT_ONE_CALL'); }
      }
      editor.selection = original;
      ensure(asked === 0 && !doc.isDirty && doc.getText() === consumer);
    });
    await check('dirty-source-pauses-delivery', async () => {
      policy = await ws.openTextDocument(source);
      const edit = new vscode.WorkspaceEdit();
      edit.replace(source, new vscode.Range(policy.positionAt(0), policy.positionAt(policy.getText().length)), newSource);
      const start = events.length, epoch = invalidated;
      ensure(await ws.applyEdit(edit));
      ensure(policy.isDirty && win.activeTextEditor === editor && fs.readFileSync(source.fsPath, 'utf8') === oldSource);
      const paused = await waitPacket(start, 'paused');
      ensure(!paused.evidence && !paused.example && invalidated > epoch);
      ensure(await api.contextForActiveEditor() === undefined);
    });
    await check('saved-change-autofills-only-current-evidence', async () => {
      const start = events.length;
      ensure(await policy.save());
      const p = await waitPacket(start, 'changed');
      ensure(p.evidence?.signature === 'api(items, *, cap)' && p.evidence.sourceId === sourceId);
      ensure(!p.example && !Object.hasOwn(p, 'example'));
      await until(async () => {
        const lens = await title(editor.document);
        return lens?.includes('api(items, *, cap)') && !lens.includes('legacy_count');
      });
    });
    await check('unbound-candidate-rejected-without-registration', async () => {
      ensure(!await api.validateCall(key, example));
      ensure(!await api.validateCall('other_key',current));
      ensure(await api.validateCall(key,current));
      ensure((await api.contextForActiveEditor()).status === 'changed');
      ensure(!editor.document.isDirty && editor.document.getText() === consumer);
    });
    await check('withdrawal-during-local-model-listing-sends-no-payload', async () => {
      const workflow = require(path.join(extension.extensionPath, 'workflow.cjs'));
      const http = require('node:http');
      const wire = [];
      let disabled;
      const server = http.createServer((request,response) => {
        wire.push([request.method, request.url]);
        if (request.method !== 'GET') { response.writeHead(400); response.end(); return; }
        disabled = api.test.disable();
        disabled.then(() => {
          if (!response.destroyed) response.end(JSON.stringify({models:[{name:'qwen2.5-coder:7b',
            digest:'dae161e27b0e90dd1856c8bb3209201fd6736d8eb66298e75ed87571486f4364'}]}));
        });
      });
      try {
        await new Promise((resolve,reject) => {server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
        const packet=await api.contextForActiveEditor();
        const before=editor.document.getText();
        const at=before.indexOf(example);
        const range=editor.selection=new vscode.Selection(editor.document.positionAt(at),
          editor.document.positionAt(at+example.length));
        const result=await workflow.draft(vscode,api,{editor,packet,range,model:'qwen2.5-coder:7b',
          port:server.address().port,seed:1,format:'call',task:{key,symbol:'quota',intent:'adapt',
          variables:['local_batch','legacy_count'],request:'Adjust the limit.'},authorize:async()=>true,
          approve:async()=>{throw Error('UNEXPECTED_PREVIEW');}});
        await disabled;
        ensure(!result.applied && result.reason==='CANCELLED' && !result.requestHash);
        ensure(editor.document.getText()===before && !editor.document.isDirty && !api.test.active());
        ensure(wire.length===1 && wire[0][0]==='GET' && wire[0][1]==='/api/tags');
      } finally {
        server.closeAllConnections();
        await new Promise(resolve=>server.close(resolve));
      }
      const start=events.length;
      await api.test.configure(control.node,control.python);
      ensure((await waitPacket(start,'changed')).evidence.signature==='api(items, *, cap)');
    });
    await check('disable-disconnects-and-clears-delivery', async () => {
      const epoch = invalidated;
      await api.test.disable();
      ensure(!api.test.active() && !api.test.pid() && invalidated > epoch);
      await detached();
      const start = events.length;
      await show(other);
      editor = await show(mapper);
      await detached();
      await delay(250); // cover both watcher and editor debounce windows
      ensure(events.length === start && !violation);
    });
    await check('reenable-rechecks-current-source', async () => {
      const start = events.length;
      await api.test.configure(control.node, control.python);
      const p = await waitPacket(start, 'changed');
      ensure(p.evidence?.signature === 'api(items, *, cap)' && !p.example);
    });
    await check('retire-clears-and-key-can-be-explicitly-renewed', async () => {
      const epoch = invalidated;
      await api.test.retire(key);
      ensure(invalidated > epoch);
      await detached();
      const start = events.length;
      await api.test.remember({ key, sourceId, example: current });
      ensure((await waitPacket(start, 'eligible')).example === current);
    });
    await check('same-filename-replacement-cannot-inherit-binding', async () => {
      ensure(win.activeTextEditor === editor && !editor.document.isDirty);
      await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
      await show(other);
      // Hold the original physical file under a fresh name so its identity cannot be reused.
      const archived = vscode.Uri.file(path.join(demo, 'previous.py'));
      ensure(path.relative(demo, fs.realpathSync.native(demo)) === '' && fs.lstatSync(mapper.fsPath).isFile());
      await ws.fs.rename(mapper, archived, { overwrite: false });
      create(mapper, replacement);
      const start = events.length;
      editor = await show(mapper);
      await until(() => editor.document.getText().replace(/\r\n/g, '\n') === replacement);
      await detached();
      await delay(250);
      ensure(events.length === start && !violation);
    });
    await check('detached-registration-retires-by-key', async () => {
      await api.test.retire(key);
      await detached();
      const start = events.length;
      await api.test.remember({ key, sourceId, example: 'quota(values, cap=count)' });
      ensure((await waitPacket(start, 'eligible')).example === 'quota(values, cap=count)');
      await api.test.retire(key);
      await detached();
    });
    await check('active-consumer-replacement-revokes-observers', async () => {
      const start = events.length;
      await api.test.remember({ key, sourceId, example: 'quota(values, cap=count)' });
      await waitPacket(start, 'eligible');
      const epoch = invalidated;
      ensure(win.activeTextEditor === editor && !editor.document.isDirty);
      // Keep focus in place while an external save swaps physical files.
      const archived = path.join(demo, 'detached.py');
      ensure(!fs.existsSync(archived) && fs.lstatSync(mapper.fsPath).isFile());
      fs.renameSync(mapper.fsPath, archived);
      create(mapper, replacement + '# new identity\n');
      await until(() => invalidated > epoch);
      ensure(win.activeTextEditor === editor);
      await detached();
      await api.test.retire(key);
    });
    await check('no-stale-or-post-disable-publication', async () => {
      await api.test.disable();
      ensure(!api.test.active() && !api.test.pid() && !violation);
    });
  } finally {
    for (const item of disposables) item.dispose();
    if (api.test.active()) await api.test.disable();
  }
}

async function run() {
  let context;
  try { context = location(); } catch { throw Error('INVALID_GUARD_FIXTURE'); }
  const checks = [];
  async function check(name, body) {
    const entry = { name, passed: false };
    checks.push(entry);
    await body();
    entry.passed = true;
  }
  let ok = false;
  try {
    await exercise(context, check);
    ok = checks.length === 18 && checks.every(c => c.passed);
  } catch { /* Keep only the failed check category. */ }
  try {
    fs.writeFileSync(context.out, JSON.stringify({ phase: 'guards', ok, checks }) + '\n', { flag: 'wx' });
  } catch { throw Error('GUARD_RESULT_UNAVAILABLE'); }
  if (!ok) throw Error('GUARD_CHECK_FAILED');
}

module.exports = { run };
