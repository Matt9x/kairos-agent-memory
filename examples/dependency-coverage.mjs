import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyMemoryCommand } from '../src/features/memory/memoryCore.mjs';
import { recallRanked } from './ranked-recall.mjs';
import { parseSections } from './source-scope.mjs';

const guideName = '项目 指南.md', supportName = '独立 说明.md', authorName = '作者 声明.json';
const sections = [
  ['card','Build the preview from the layout and tone sections.','预览使用布局与色调两段。'],
  ['layout','Use the two-column layout and its contrast notes.','采用双栏布局，参照对比度段。'],
  ['tone','Use neutral tones and the contrast notes.','采用中性色调，参照对比度段。'],
  ['contrast','Inspect previews in grayscale.','用灰阶检查预览。'],
  ['caption','Keep the preview caption short.','预览说明保持简短。'],
  ['credits','Example notes prepared Monday.','周一整理本例笔记。'],
];
const makeGuide = rows => '# Fixture guide / 示例指南\n\n' + rows.map(([id,en,zh])=>
  '## anchor:'+id+'\nEN: '+en+'\nZH: '+zh).join('\n\n')+'\n';
const supportText = 'Keep the test guide in the project folder.\n在项目目录保留测试指南。\n';
const schema='synthetic-authored-section-graph/v1';
const declarations = [
  ['card',['layout','tone']], ['layout',['contrast']], ['tone',['contrast']],
  ['contrast',[]], ['caption',[]], ['credits',[]],
];
const makeRegistry = rows => JSON.stringify({schema,nodes:rows.map(([id,uses])=>({id,uses}))},null,2)+'\n';
const originalGuide = makeGuide(sections);
const originalRegistry = makeRegistry(declarations);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const idOK = id => typeof id === 'string' && /^[a-z][a-z0-9-]{0,23}$/.test(id);
const scopes = { headline:'card', 'layout-note':'layout', caption:'caption', independent:null };
const ids = Object.keys(scopes);
const labels = ['Preview needs layout and tone. / 预览包含布局与色调。',
  'Use the preview layout. / 使用预览布局。','Keep captions short. / 说明保持简短。',supportText.trim()];
const relationshipId='dependency-coverage-fixture';
const at='2026-09-15T00:00:00.000Z', now='2026-09-15T00:00:01.000Z';
const anchorId=id=>'guide#'+id;
const decode = bytes => new TextDecoder('utf-8',{fatal:true}).decode(bytes);

export function readDeclarations(bytes) {
  if (!Buffer.isBuffer(bytes)) return {status:'registry_missing',graph:null};
  const invalid={status:'registry_invalid',graph:null};
  if (bytes.length > 4096) return invalid;
  let doc;
  try { doc=JSON.parse(decode(bytes)); } catch { return invalid; }
  if (doc?.schema!==schema || !Array.isArray(doc.nodes) || !doc.nodes.length || doc.nodes.length>8) return invalid;
  const graph=new Map();
  let total=0;
  for (const node of doc.nodes) {
    if (!node || typeof node!=='object' || Array.isArray(node) || Object.keys(node).length!==2) return invalid;
    const {id,uses}=node;
    if (!idOK(id) || graph.has(id) || !Array.isArray(uses) || !uses.every(idOK) || new Set(uses).size!==uses.length) return invalid;
    total+=uses.length;
    graph.set(id,[...uses].sort());
  }
  if (graph.size!==doc.nodes.length || total>16) return invalid;
  return {status:'loaded',graph};
}

// A trusted author has to provide all reachable entries, including empty
// leaf lists. No links or dependencies are inferred from the prose.
export function closeDeclared(registry, root) {
  if (registry.status!=='loaded') return {status:registry.status};
  const open=new Set(), unique=new Set(), edges=[], shared=[];
  const graph=registry.graph;
  function visit(id) {
    if (open.has(id)) return {status:'cycle',at:id};
    if (unique.has(id)) {shared.push(id);return null;}
    if (!graph.has(id)) return {status:'node_undeclared',at:id};
    open.add(id);
    for (const child of graph.get(id)) {
      edges.push(id+'>'+child);
      const missing=visit(child);
      if (missing) return missing;
    }
    open.delete(id);
    unique.add(id);
    return null;
  }
  const problem=visit(root);
  return problem ?? {status:'closed',ids:[...unique].sort(), edges:edges.sort(), shared:[...new Set(shared)].sort()};
}

function observe(dir) {
  const counts=[];
  const [guide,support,manifest]=[guideName,supportName,authorName].map(name=>{
    try {
      const path=join(dir,name), meta=lstatSync(path);
      if (!meta.isFile() || meta.size>4096) throw new Error('Expected a bounded fixture file');
      const bytes=readFileSync(path);
      if (bytes.length!==meta.size) throw new Error('Fixture size changed');
      counts.push({name,state:'read',bytes:bytes.length});
      return bytes;
    } catch { counts.push({name,state:'unavailable',bytes:null}); return null; }
  });
  const parsed=guide ? parseSections(guide) : {status:'unavailable',table:new Map(),sectionHashes:0};
  const registry=readDeclarations(manifest);
  function source(id,digest,content) {return {id,relationshipId,sourceDigest:digest,content,visibility:'active'};}
  const file=(id,bytes)=>bytes ? source(id,sha(bytes),bytes.toString('utf8')) : null;
  const other=file('independent',support);
  const whole=[file('guide',guide),other].filter(Boolean);
  const anchor=[...[...parsed.table].filter(([,v])=>v.status==='seen').map(([id,v])=>source(anchorId(id),v.digest,v.content)),other].filter(Boolean);
  return {whole,anchor,registry,parsed,raw:{guide:guide?.toString('utf8')??null,
    support:support?.toString('utf8')??null,registry:manifest?.toString('utf8')??null},
    guideDigest:whole.find(s=>s.id==='guide')?.sourceDigest??null,registryDigest:manifest?sha(manifest):null,
    observations:{reads:counts, dataRead:counts.slice(0,2).filter(r=>r.state==='read').length,
      registryRead:manifest?1:0, parses:guide?1:0, anchorHashes:parsed.sectionHashes}};
}

function versioned(sources, old=[]) {
  return sources.map(source=>({...source,sourceVersion:old.some(saved=>saved.id===source.id&&saved.sourceDigest!==source.sourceDigest)?'v2':'v1'}));
}
function seed(sources, byClaim) {
  const withVersion=versioned(sources);
  const byId=new Map(withVersion.map(s=>[s.id,s]));
  const snapshot={relationships:[{id:relationshipId,state:'active'}],sources:withVersion,claims:ids.map((id,i)=>({
    id,statement:labels[i],relationshipId,visibility:'active',status:'candidate',sourceVersion:'claim-1',
    createdAt:at,updatedAt:at,sources:byClaim[id].map(sourceId=>{
      const source=byId.get(sourceId);
      return {sourceId,sourceVersion:source.sourceVersion,sourceDigest:source.sourceDigest};
    }),
  }))};
  // Confirm only the known starting synthetic fixtures, never a newer source.
  return ids.reduce((s,claimId)=>applyMemoryCommand(s,{kind:'confirm',claimId,relationshipId,now:at}),snapshot);
}
const scopeMap=fn=>Object.fromEntries(ids.map(id=>[id,scopes[id] ? fn(scopes[id]) : ['independent']]));
const actual=(remembered,sources,allow=ids)=>recallRanked({...remembered,sources:versioned(sources,remembered.sources)},
  allow.map(id=>id ? {metadata:{claimId:id}} : null),{relationshipId,now,candidateBudget:4,limit:4}).items.map(r=>r.id);
const equal=(x,y)=>JSON.stringify(x)===JSON.stringify(y);

function compare(name,saved,expected,seen) {
  const full=actual(saved.whole,seen.whole);
  const direct=actual(saved.direct,seen.anchor);
  const closureAudit=ids.map(id=>{
    const root=scopes[id];
    if (!root) return {id,status:'submitted'};
    const got=closeDeclared(seen.registry,root);
    if (got.status!=='closed') return {id,...got};
    const previous=expected[root];
    // Compare the reachable declaration as well as its set of source IDs.
    // The stored historical refs are never reconstructed from a live edit.
    if (!equal(got.edges,previous.edges) || !equal(got.ids,previous.ids)) return {id,...got,status:'declaration_changed'};
    const absent=got.ids.find(key=>seen.parsed.table.get(key)?.status!=='seen');
    if (absent) return {id,...got,status:'anchor_unverified',at:absent};
    return {id,...got,status:'submitted'};
  });
  const closed=actual(saved.closed,seen.anchor,closureAudit.map(r=>r.status==='submitted'?r.id:null));
  for (const r of closureAudit) r.core=r.status!=='submitted'?'not_submitted':closed.includes(r.id)?'returned':'filtered';
  const info=Object.fromEntries(sections.map(([id])=>[id,seen.parsed.table.get(id)?.digest??null]));
  return { case:name, guideDigest:seen.guideDigest,registryDigest:seen.registryDigest, anchors:info,
    whole:full,direct,closed,closureAudit,work:seen.observations };
}

function cases() {
  const change=(id,en,zh)=>makeGuide(sections.map(row=>row[0]===id?[id,en,zh]:row));
  const graph=(key,uses)=>makeRegistry(declarations.map(r=>r[0]===key?[key,uses]:r));
  return [
    ['initial',originalGuide,originalRegistry],
    ['credits-only',change('credits','Example notes prepared Tuesday.','周二整理本例笔记。'),originalRegistry],
    ['second-hop-contrast',change('contrast','Inspect previews in sepia.','用棕褐色检查预览。'),originalRegistry],
    ['owner-edited',change('card','Build the preview from the layout section.','预览只使用布局段。'),originalRegistry],
    ['registry-missing',originalGuide,null],
    ['reachable-leaf-undeclared',originalGuide,makeRegistry(declarations.filter(([id])=>id!=='contrast'))],
    ['cycle',originalGuide,graph('contrast',['card'])],
    ['same-set-rewired',originalGuide,graph('tone',['layout'])],
    ['second-hop-anchor-missing',makeGuide(sections.filter(([id])=>id!=='contrast')),originalRegistry],
  ];
}

export function runDependencyCoverage({onCapture=()=>{}}={}) {
  const root=mkdtempSync(join(tmpdir(),'Kairos 作者 依赖 '));
  try {
    const fixture=name=>{
      const d=join(root,name);
      mkdirSync(d,{mode:0o700});
      for (const [file,text] of [[guideName,originalGuide],[supportName,supportText],[authorName,originalRegistry]]) {
        writeFileSync(join(d,file),text,{flag:'wx'});
      }
      return d;
    };
    const capture=(dir,name)=>{const s=observe(dir);onCapture({name,...s.raw});return s;};
    const before=capture(fixture('saved'),'saved');
    const required=Object.fromEntries(Object.values(scopes).filter(Boolean).map(id=>[id,closeDeclared(before.registry,id)]));
    const saved={whole:seed(before.whole,scopeMap(()=>['guide'])),
      direct:seed(before.anchor,scopeMap(id=>[anchorId(id)])),
      closed:seed(before.anchor,scopeMap(id=>required[id].ids.map(anchorId)))};
    const rows=cases().map(([name,guide,manifest])=>{
      const d=fixture(name);
      if (guide!==originalGuide) writeFileSync(join(d,guideName),guide);
      if (manifest===null) unlinkSync(join(d,authorName)); // fixture-owned fault only
      else if (manifest!==originalRegistry) writeFileSync(join(d,authorName),manifest);
      return compare(name,saved,required,capture(d,name));
    });
    return {fixture:'synthetic-declared-transitive-anchors/v1',ranked:ids,baseline:{
      guideDigest:before.guideDigest,registryDigest:before.registryDigest,required,
      refs:Object.fromEntries(saved.closed.claims.map(c=>[c.id,c.sources])),work:before.observations,
    },rows};
  } finally { rmSync(root,{recursive:true,force:true}); }
}

if (process.argv[1]===fileURLToPath(import.meta.url)) {
  const args=process.argv.slice(2);
  if (args.length>1 || (args.length===1 && args[0]!=='--json')) {
    console.error('Usage: node examples/dependency-coverage.mjs [--json]'); process.exitCode=1;
  } else {
    const x=runDependencyCoverage();
    if (args.length) console.log(JSON.stringify(x,null,2));
    else {
      console.log('Actual temporary files. Explicit synthetic graph. No semantics or actions.');
      console.log('Case | Whole-file | Direct-only control | Declared closure');
      for (const r of x.rows) console.log([r.case,r.whole.join(','),r.direct.join(','),r.closed.join(',')].join(' | '));
      console.log('Headline retains four unique references, including one shared contrast anchor.');
    }
  }
}
