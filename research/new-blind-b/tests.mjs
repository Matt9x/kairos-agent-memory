import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { here, study, sha, safeFile, read, oldIndex, serialize, compiler, parse, question, key, save, privateDir } from './old.mjs';
import { blank, validate, tally } from './schema.mjs';
import { engine, replay, resolver } from './researcher.mjs';

const index = read(join(here,'forms/index.json'));
test('the public index names one question per distinct original owner without revealing the operation or answer', () => {
  const { digest, ...body } = index;
  assert.equal(digest,sha(serialize(body)));
  assert.deepEqual(Object.keys(body).sort(),['notices','promptsSha256','questions','schema','starter']);
  assert.equal(index.questions.length,2071);
  for (const q of index.questions) {
    assert.deepEqual(Object.keys(q).sort(),['column','id','line','owner','sha256']);
    assert.match(q.owner,/^B\d{2}$/);
    assert.match(q.id,/^[a-f0-9]{24}$/);
    assert.match(q.sha256,/^[a-f0-9]{64}$/);
  }
  const {items,starter} = oldIndex();
  const catalog = JSON.parse(safeFile(study,'evidence/releases.json','095166ffa9ef58e593766ef54fc3c5a744c27621d39f508675ada4388254ab84'));
  const owners = new Map();
  for (const item of items) {
    const owner=catalog.rows[item.u.slot].old.repository.split('/')[0].toLowerCase();
    const rank=sha('kairos/m6-lexical-b/owner-starter/1\0'+item.u.id);
    if (!owners.has(owner)||owners.get(owner).rank>rank) owners.set(owner,{id:item.id,rank});
  }
  assert.equal(owners.size,68);
  assert.deepEqual(starter,[...owners.values()].map(v=>v.id));
  assert.deepEqual(index.starter,starter);
  assert.equal(new Set(items.map(item=>item.u.fileSha256)).size,248);
  assert.equal(items.filter(item=>item.u.callerLine===item.u.subjectLine).length,12);
});

test('both actual templates return missing, even if a digest is supplied and no source cache exists', () => {
  for(const scope of ['starter','full']) {
    const file=join(here,'forms',scope+'.blank.json');
    const original=readFileSync(file);
    assert.deepEqual(original,serialize(blank(index,scope)));
    const out=JSON.parse(execFileSync(process.execPath,[join(here,'compare.mjs'),file,'--sealed',sha(original),
      join(here,'cache/does-not-exist')],{windowsHide:true}));
    assert.equal(out.coverage.recorded,0);
    assert.equal(out.coverage.missing,2071);
    assert.equal(out.humanComparison,null);
    assert.equal(out.humanCurrentTruth,null);
  }
});

test('only synthetic input exercises the response schema and malformed rows', () => {
  const sample={digest:sha('synthetic'),starter:['case-a','case-b'],questions:[{id:'case-a'},{id:'case-b'},{id:'case-c'}]};
  const form=blank(sample,'starter');
  const first=form.rows[0];
  first.direct=true; first.occurrences=0; first.selection='anchors'; first.anchors=[[1,1]];
  form.rows[1].direct='unknown';
  assert.equal(tally(sample,validate(sample,form)).uncertain,1);
  for (const invalid of [{occurrences:-1},{anchors:[[0,1]]},{anchors:[[1,1],[1,1]]},{selection:'invalid'},
    {privateField:'rejected'},{direct:'unknown'},{id:'wrong'}]) {
    const copy=structuredClone(form); Object.assign(copy.rows[0],invalid);
    assert.throws(()=>validate(sample,copy));
  }
  assert.throws(()=>validate(sample,{...form,studySha256:'incorrect'}));
  assert.throws(()=>validate(sample,{...form,rows:[...form.rows].reverse()}));
  assert.throws(()=>validate(index,form));
});

test('private reader has no embedded term list, reference count, follow-up or source code',
  {skip:!existsSync(join(privateDir,'review.html'))},()=>{
    const html=readFileSync(join(privateDir,'review.html'),'utf8');
    assert.ok(html.includes("default-src 'none'") && !html.includes('innerHTML') && !html.includes('fetch('));
    assert.deepEqual(JSON.parse(html.match(/id="old-index">([^<]+)<\/script>/)[1]),index);
    const prompts=JSON.parse(safeFile(privateDir,'prompts.json',index.promptsSha256));
    assert.equal(prompts.cards.length,index.questions.length);
    for(const [i,card] of prompts.cards.entries()){
      assert.deepEqual(Object.keys(card).sort(),['id','prompt','target']);
      assert.equal(card.id,index.questions[i].id);
      assert.ok(!html.includes(card.prompt));
    }
    const files=readdirSync(privateDir).sort();
    assert.deepEqual(files,['README.zh-CN.md','full.blank.json','index.json','notices','prompts.json','review.html','sources','starter.blank.json'].sort());
    for (const [folder, filenames] of [['sources',new Set(index.questions.map(q=>q.sha256))],['notices',new Set(Object.values(index.notices))]]) {
      assert.equal(readdirSync(join(privateDir,folder)).length,filenames.size);
      for(const digest of filenames) {
        const data=safeFile(privateDir,folder+'/'+digest+'.txt',digest);
        assert.ok(!html.includes(data.toString('utf8')));
      }
    }
  });

test('separate synthetic syntax fixture exercises the pinned gate without accepting or grading any study response',
  {skip:process.env.KAIROS_BLIND_B_ENGINE!=='1'},async()=>{
    const ts=await compiler(), api=await engine(ts);
    const path='fixture.ts';
    const make=(side,value)=>{
      const root=join(here,'cache/synthetic-gate',side);
      const bytes=Buffer.from('function visit(){ return measure(); }\nfunction measure(){ return '+value+'; }\n');
      save(join(root,path),bytes);
      const ast=parse(ts,path,bytes);
      return {ast,resolve:resolver(api,root,path,ast)};
    };
    const a=make('before',7), b=make('after',8);
    const term={type:'return',term:key('return',['number',7]),count:1};
    assert.equal(question(ts,a.ast.declarations[1].node,term),'return 直接返回字面量 7。');
    const pair={caller:a.ast.declarations[0],subject:a.ast.declarations[1]};
    const item={u:{expected:term}};
    assert.equal(replay(api,item,pair,['visit'],a.resolve,b.resolve).allowed,true);
    assert.equal(replay(api,item,pair,['visit','measure'],a.resolve,b.resolve).allowed,false);
    assert.equal(replay(api,item,pair,[null],a.resolve,b.resolve).allowed,false);
  });
