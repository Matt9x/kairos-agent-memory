// The page embeds metadata only. Prompt terms and source texts require explicit local file selection.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { here, project, privateDir, safeFile, sha, save, serialize } from './old.mjs';
import { blank } from './schema.mjs';

const demo = process.argv[2] === '--synthetic';
const dest = demo ? join(here,'cache/fixture') : privateDir;
const style = safeFile(project,'research/new-probes/review-template.html',
  '1425b8186a00855523c66c44848b4f559ff0ceae9614f37ae3f422b94c58403a').toString('utf8').match(/<style>([\s\S]*?)<\/style>/)[1];
const textual = file => readFileSync(join(here,file),'utf8').replace(/\r\n?/g,'\n');
const code = '(() => {\n"use strict";\n' + textual('schema.mjs').replace(/^export /gm,'') + '\n' + textual('reader.mjs') + '\n})();';
const codeDigest = createHash('sha256').update(code).digest('base64');
function demoIndex() {
  const raw = 'function caller(){ return helper(); }\nfunction helper(){ return 7; }\n/* <img src=x onerror="window.injected=1"> */\n';
  const questions = Array.from({length:3}, (_,i) => ({id:sha('synthetic-id-'+i).slice(0,24),owner:'X'+i%2,sha256:sha(raw),line:1,column:1}));
  const starter = questions.slice(0,2).map(q=>q.id);
  const prompts = {schema:'kairos/lexical-b-private-prompts/1',
    cards:questions.map(({id})=>({id,target:'helper',prompt:'确认指定测试常量的返回语句。'}))};
  save(join(dest,'prompts.json'),prompts);
  save(join(dest,'fixture.txt'),raw);
  const body={schema:'kairos/lexical-b-questions/1',synthetic:true,promptsSha256:sha(serialize(prompts)),starter,
    notices:{X0:sha('test'),X1:sha('test')},questions};
  const index = {...body,digest:sha(serialize(body))};
  save(join(dest,'index.json'),index);
  for (const group of ['starter','full']) save(join(dest,group+'.blank.json'),blank(index,group));
  return index;
}
const index = demo ? demoIndex() : JSON.parse(safeFile(here,'forms/index.json',
  'b341c26e9a743963d2349b5dee7e7fcf4c30fdb810e7e0ab44915d8c8105ac04'));
const {digest,...data}=index;
assert.equal(digest,sha(serialize(data)));
assert.equal(index.synthetic===true,demo);
const terms = safeFile(dest,'prompts.json',index.promptsSha256);
const prompts = JSON.parse(terms);
assert.equal(prompts.cards.length,index.questions.length);
for(const [i,q] of index.questions.entries()) {
  assert.deepEqual(Object.keys(q).sort(),['column','id','line','owner','sha256']);
  assert.deepEqual(Object.keys(prompts.cards[i]).sort(),['id','prompt','target']);
  assert.equal(prompts.cards[i].id,q.id);
}
const metadata=JSON.stringify(index).replaceAll('<','\\u003c').replaceAll('>','\\u003e').replaceAll('&','\\u0026');
const html=textual('reader.html.in').replace('@@STYLE@@',()=>style).replace('@@CODE@@',()=>code)
  .replace('@@HASH@@',()=>codeDigest).replace('@@META@@',()=>metadata);
assert.ok(!code.includes('</script>')&&!html.includes('@@'));
mkdirSync(dest,{recursive:true});
if (process.argv.includes('--verify')) assert.equal(sha(readFileSync(join(dest,'review.html'))),sha(html));
else save(join(dest,'review.html'),html);
if (!demo) save(join(dest,'README.zh-CN.md'),textual('BLIND.zh-CN.md'));
console.log(JSON.stringify({ synthetic:demo, starter:index.starter.length, full:index.questions.length, htmlSha256:sha(html) }));
