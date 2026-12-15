import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyMemoryCommand } from '../src/features/memory/memoryCore.mjs';
import { recallRanked } from './ranked-recall.mjs';

const heading = '# Fixture guide / 示例指南';
const palette = ['EN: Preview theme is teal.', 'ZH: 预览主题用青色。'];
const contrast = ['EN: Inspect the theme in grayscale.', 'ZH: 用灰阶检查主题。'];
const credits = ['EN: Example notes prepared Monday.', 'ZH: 周一整理本例笔记。'];
const ordered = [['palette', palette], ['contrast', contrast], ['credits', credits]];
const primaryName = '项目 指南.md';
const supportName = '独立 说明.md';
const supportText = 'Keep the test guide in the project folder.\n在项目目录保留测试指南。\n';
const ids = ['palette', 'contrast', 'together', 'independent'];
const claims = [
  'Preview theme is teal. / 预览主题用青色。',
  'Inspect the theme in grayscale. / 用灰阶检查主题。',
  'Preview theme is teal, checked in grayscale. / 预览用青色，并在灰阶视图检查。',
  supportText.trim(),
];
const required = {
  palette: ['guide#palette'], contrast: ['guide#contrast'],
  together: ['guide#palette','guide#contrast'], independent: ['support'],
};
const whole = { palette:['guide'], contrast:['guide'], together:['guide'], independent:['support'] };
const project = 'synthetic-anchor-example';
const t0 = '2026-09-15T00:00:00.000Z';
const t1 = '2026-09-15T00:00:01.000Z';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const make = sections => heading + '\n\n' + sections.map(([id, lines]) =>
  ['## anchor:' + id, ...lines].join('\n')).join('\n\n') + '\n';
const original = make(ordered);

export function parseSections(bytes) {
  const invalid = () => ({ status:'invalid_format', table:new Map(), sectionHashes:0 });
  if (!Buffer.isBuffer(bytes) || bytes.length === 0 || bytes.length > 4096) return invalid();
  let text;
  try { text = new TextDecoder('utf-8', {fatal:true,ignoreBOM:true}).decode(bytes); }
  catch { return invalid(); }
  if (!text.endsWith('\n') || /[\r\u0000]/.test(text)) return invalid();
  const groups = text.slice(0,-1).split('\n\n');
  if (groups.shift() !== heading || groups.length < 1 || groups.length > 8) return invalid();
  const rows = new Map();
  for (const group of groups) {
    const lines = group.split('\n');
    const id = /^## anchor:([a-z][a-z0-9-]{0,23})$/.exec(lines[0])?.[1];
    if (!id || lines.length !== 3 || !/^EN: \S.*$/.test(lines[1]) || !/^ZH: \S.*$/.test(lines[2])) return invalid();
    const content = lines.slice(1).join('\n') + '\n';
    const list = rows.get(id) ?? [];
    list.push(content);
    rows.set(id,list);
  }
  let sectionHashes = 0;
  const table = new Map();
  for (const [id, list] of rows) {
    if (list.length !== 1) { table.set(id,{ status:'ambiguous', occurrences:list.length }); continue; }
    const content = list[0];
    table.set(id,{ status:'seen', occurrences:1, content, digest:sha(Buffer.from(content)) });
    sectionHashes++;
  }
  return {status:'supported',table,sectionHashes};
}

// The parent writes every fixture, then reads once per known path. The
// same captured buffers serve both policies; no untrusted inputs are paths.
function capture(dir) {
  const reads = [];
  const files = [primaryName,supportName].map(name => {
    try {
      const path = join(dir,name), meta = lstatSync(path);
      if (!meta.isFile() || meta.size > 4096) throw new Error('Fixture file is not a bounded regular file');
      const bytes = readFileSync(path);
      if (bytes.length !== meta.size) throw new Error('Fixture size changed');
      reads.push({name,status:'read',bytes:bytes.length});
      return {bytes,digest:sha(bytes),text:bytes.toString('utf8')};
    } catch {
      reads.push({name,status:'unavailable',bytes:null});
      return null;
    }
  });
  const parsed = files[0] ? parseSections(files[0].bytes) : {status:'file_unavailable',table:new Map(),sectionHashes:0};
  const source = (id, row) => ({id,content:row.text ?? row.content,relationshipId:project,
    sourceDigest:row.digest,visibility:'active'});
  const fileSources = [files[0] && source('guide',files[0]),files[1] && source('support',files[1])].filter(Boolean);
  const anchorSources = [
    ...[...parsed.table].filter(([,r])=>r.status==='seen').map(([id,row])=>source('guide#'+id,row)),
    files[1] && source('support',files[1]),
  ].filter(Boolean);
  const events = { fileAttempts:reads.length, fileReads:reads.filter(r=>r.status==='read').length,
    wholeFileHashes:files.filter(Boolean).length, guideParsePasses:files[0]?1:0,
    anchorHashes:parsed.sectionHashes, reads };
  return {fileSources,anchorSources,parsed,events,wholeDigest:files[0]?.digest ?? null, captured:files.map(f=>f?.text ?? null)};
}
const versioned = (current, historical = []) => current.map(s => ({
  ...s, sourceVersion:(historical.find(h=>h.id===s.id)?.sourceDigest ?? s.sourceDigest)===s.sourceDigest?'v1':'v2',
}));
function seed(sources, scope) {
  const by = new Map(sources.map(s=>[s.id,s]));
  const snapshot = {relationships:[{id:project,state:'active'}],sources,claims:ids.map((id,i)=>({
    id,statement:claims[i],relationshipId:project,status:'candidate',createdAt:t0,updatedAt:t0,
    visibility:'active',sourceVersion:'claim-1',
    sources:scope[id].map(sourceId=>{
      const s=by.get(sourceId);
      return {sourceId,sourceVersion:s.sourceVersion,sourceDigest:s.sourceDigest};
    }),
  }))};
  return ids.reduce((s,claimId)=>applyMemoryCommand(s,{ kind:'confirm',relationshipId:project,now:t0,claimId }),snapshot);
}
const hit = id => id ? {metadata:{claimId:id}} : null;
const retrieve = (snapshot, ranked) => recallRanked(snapshot, ranked.map(hit), {
  relationshipId:project,now:t1,candidateBudget:4,limit:4,
}).items.map(item=>item.id);

function compare(kept, current, row) {
  const { fileSources,anchorSources,parsed,events,wholeDigest } = current;
  const fullSources = versioned(fileSources,kept.strict.sources);
  const anchoredSources = versioned(anchorSources,kept.anchored.sources);
  const strict = retrieve({...kept.strict,sources:fullSources},ids);
  const fixedClaims = kept.anchored.claims.map(c=>row==='incomplete-refs' && c.id==='together'
    ? {...c,sources:c.sources.slice(0,1)} : c);
  const status = Object.fromEntries(['palette','contrast','credits'].map(id=>{
    const current = parsed.table.get(id);
    const historical = kept.anchored.sources.find(s=>s.id==='guide#'+id);
    if (!current) return [id,{state:parsed.status==='supported'?'missing':parsed.status,
      previous:historical.sourceDigest,current:null,occurrences:0}];
    if (current.status==='ambiguous') return [id,{state:'ambiguous',previous:historical.sourceDigest,current:null,occurrences:current.occurrences}];
    return [id,{state:current.digest===historical.sourceDigest?'same':'changed',
      previous:historical.sourceDigest,current:current.digest,occurrences:1}];
  }));
  const checks = fixedClaims.map(c=>{
    const must = row==='no-declared-scope' && c.id==='together' ? null : required[c.id];
    const refs = c.sources.map(r=>r.sourceId);
    if (!must) return {id:c.id,outcome:'scope_unknown',required:null,references:refs};
    if (refs.length!==must.length || new Set(refs).size!==must.length || !must.every(id=>refs.includes(id))) {
      return {id:c.id,outcome:'reference_set_incomplete',required:must,references:refs};
    }
    const sources = must.map(id=>{
      if (id!=='support') return status[id.slice('guide#'.length)].state;
      const current=anchorSources.find(s=>s.id===id);
      return !current?'file_unavailable':current.sourceDigest===kept.anchored.sources.find(s=>s.id===id).sourceDigest?'same':'changed';
    });
    const unknown = sources.some(s=>!['same','changed'].includes(s));
    return {id:c.id,outcome:unknown?'anchor_unknown':sources.includes('changed')?'reference_changed':'projected',
      required:must,references:refs};
  });
  // Don't fill a blocked rank with new upstream candidates. Same document,
  // scope and intended dependencies; the granularity of the source differs.
  const submitted = r=>['projected','reference_changed'].includes(r.outcome);
  const allowed = checks.map(r=>submitted(r) ? r.id : null);
  const anchored = retrieve({...kept.anchored,claims:fixedClaims,sources:anchoredSources},allowed);
  for (const r of checks) r.core = submitted(r) ? anchored.includes(r.id)?'returned':'filtered' : 'not_submitted';
  return { case:row, wholeDigest, parse:parsed.status, anchors:status, hint:'Only declared anchor bytes; not a whole-document claim.',
    strict, anchored, checks, work:events };
}

function cases() {
  const edit = (key,lines) => ordered.map(([id,old])=>[id,id===key?lines:old]);
  const plum = ['EN: Preview theme is plum.', 'ZH: 预览主题用紫色。'];
  const sepia = ['EN: Inspect the theme in sepia.', 'ZH: 用棕褐色检查主题。'];
  return [
    ['initial',original],
    ['credits-only',make(edit('credits',['EN: Example notes prepared Tuesday.','ZH: 周二整理本例笔记。']))],
    ['palette-edited',make(edit('palette',plum))],
    ['contrast-edited',make(edit('contrast',sepia))],
    ['both-dependencies-edited',make([['palette',plum],['contrast',sepia],ordered[2]])],
    ['duplicate-palette',make([...ordered,['palette',palette]])],
    ['missing-palette',make(ordered.filter(([id])=>id!=='palette'))],
    ['no-declared-scope',original],
    ['incomplete-refs',original],
    ['unsupported-format',original.replace('EN: Preview theme is teal.','### Nested note')],
    ['file-unavailable',null],
  ];
}

export function runSourceScope({onCapture=()=>{}}={}) {
  const dir = mkdtempSync(join(tmpdir(),'Kairos 锚点 夹具 '));
  try {
    function fixture(name) {
      const d=join(dir,name);
      mkdirSync(d,{mode:0o700});
      writeFileSync(join(d,primaryName),original,{flag:'wx'});
      writeFileSync(join(d,supportName),supportText,{flag:'wx'});
      return d;
    }
    const observe = (dir,label)=>{
      const result=capture(dir);
      const [guide,support]=result.captured;
      onCapture({label,guide,support});
      return result;
    };
    const before = observe(fixture('saved'),'saved');
    const kept = {strict:seed(versioned(before.fileSources),whole),anchored:seed(versioned(before.anchorSources),required)};
    const rows=cases().map(([name,next])=>{
      const folder=fixture(name);
      if (next===null) unlinkSync(join(folder,primaryName)); // fixture-owned control only
      else if (next!==original) writeFileSync(join(folder,primaryName),next);
      return compare(kept,observe(folder,name),name);
    });
    return {fixture:'synthetic-declared-markdown-regions/v1', files:[primaryName,supportName], ranked:ids,
      scope:{claimVersion:'claim-1',declared:required},
      baseline:{wholeDigest:before.wholeDigest, anchors:Object.fromEntries([...before.parsed.table].map(([id,r])=>[id,r.digest])),
        work:before.events}, rows };
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args=process.argv.slice(2);
  if (args.length>1 || (args.length===1 && args[0]!=='--json')) {
    console.error('Usage: node examples/source-scope.mjs [--json]'); process.exitCode=1;
  } else {
    const report=runSourceScope();
    if (args.length) console.log(JSON.stringify(report,null,2));
    else {
      console.log('Real temporary Markdown | synthetic content and declared dependencies');
      console.log('Case | Full file | Declared anchors | Real files read | Extra parser passes');
      for (const row of report.rows) console.log(
        [row.case,row.strict.join(','),row.anchored.join(','),row.work.fileReads,row.work.guideParsePasses].join(' | '));
      console.log('Anchor matches cover those declared bytes, not the whole file. No timing or semantic evaluation.');
    }
  }
}
