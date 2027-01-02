'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { EventEmitter } = require('node:events');
const { createHash } = require('node:crypto');
const http = require('node:http');
const net = require('node:net');
const { propose } = require('./assistant.cjs');

const name = 'qwen2.5-coder:7b';
const digest = 'dae161e27b0e90dd1856c8bb3209201fd6736d8eb66298e75ed87571486f4364';
const second = { name: 'qwen3:4b-instruct-2507-q8_0', digest: 'sha256:aa7252f68dda4d25dfffa65b3760af6d2c3231a140c0060c78d444686d98a374' };
const request = 'Use items as the batch and maximum as its upper bound.';
const task = { key:'q', symbol:'quota', repo:'fixture', targetVersion:'v2', intent:'repeat', request, variables:['items','maximum'] };
const signature = 'api(data, *, limit, color=...)';
const evidence = { sourceId: 'symbol:policy.py#quota', signature };
const current = { status:'current', key:'q', evidence };
const eligible = { status:'eligible', key:'q', example:'api(items, limit=maximum)' };
const options = { task, packet:current, model:name, port:4321, seed:30101, format:'call', authorized:true };
const tags = {models:[{name,digest},second]};
const success = (answer, overrides={}) => ({
  model:name, done:true, done_reason:'stop', prompt_eval_count:120, eval_count:21,
  message:{content:typeof answer==='string'?answer:JSON.stringify(answer)}, ...overrides,
});
const write = {action:'write',code:'api(items, limit=maximum)'};

// No sockets. Any unforeseen direct network path fails this test immediately.
function offline(t, plan) {
  const events = [];
  t.mock.method(net, 'createConnection', () => { throw Error('not a live test'); });
  t.mock.method(http,'request',(o,reply)=>{
    const req=new EventEmitter();
    const record={options:o};
    req.destroy=()=>{record.destroyed=true;};
    req.end=body=>{
      record.body=body;
      events.push(record);
      const step=plan(o.path,body);
      if (step?.hang) return;
      queueMicrotask(()=>{
        if (step?.error) return req.emit('error',new Error('private local path'));
        const response=Object.assign(new EventEmitter(),{
          statusCode:step?.status||200,headers:step?.headers||{},
        });
        reply(response);
        if (record.destroyed) return;
        const bytes=Buffer.from(step?.raw ?? JSON.stringify(step));
        response.emit('data',bytes.subarray(0,8));
        if (step?.abort) step.abort();
        response.emit('data',bytes.subarray(8));
        response.emit('end');
      });
    };
    return req;
  });
  t.after(()=>assert.equal(net.createConnection.mock.callCount(),0));
  return events;
}
const mockChat = (t,answer) => offline(t,p=>p==='/api/tags'?tags:answer());

test('withdrawal while listing models or while checking a write cancels the active draft',async t=>{
  const {draft}=require('./workflow.cjs');
  const bus=new EventEmitter();
  let mode='disable',live=true,mutations=0,previews=0,checks=0;
  const trace=offline(t,path=>{
    if (path==='/api/tags') return {...tags,abort:()=>{
      if (mode==='disable') bus.emit('revoke');
      if (mode==='disk') live=false;
    }};
    return success(write);
  });
  const range={start:{line:0},end:{line:0},isEqual:r=>r===range};
  const editor={selection:range,document:{version:1,getText:()=> '...'},edit:async()=>{mutations++;return true;}};
  const api={validateSelection:async()=>true,contextForActiveEditor:async()=>live?current:undefined,
    onDidInvalidate:f=>{bus.on('revoke',f);return {dispose:()=>bus.off('revoke',f)};},
    validateCall:async()=>{if (++checks===2 && mode==='retire')bus.emit('revoke');return true;}};
  const run=()=>draft({window:{activeTextEditor:editor}},api,{...options,editor,range,
    authorize:async()=>true,approve:async()=>{previews++;return true;}});
  for (const key of ['disable','disk']) {
    mode=key;live=true;
    const result=await run();
    assert.ok(!result.applied && ['CONTEXT_CHANGED','CANCELLED'].includes(result.reason));
    assert.equal(bus.listenerCount('revoke'),0);
  }
  assert.equal(previews,0);
  assert.deepEqual(trace.map(r=>r.options.method),['GET','GET']);
  mode='retire';live=true;checks=0;
  assert.equal((await run()).reason,'CONTEXT_CHANGED');
  assert.equal(bus.listenerCount('revoke'),0);
  assert.equal(previews,1);
  assert.equal(mutations,0);
});

test('a single required destination gives an offline preview, never an automatic edit',async t=>{
  const {draft}=require('./workflow.cjs');
  const trace=mockChat(t,()=>success(write));
  let picks=0,sends=0,edits=0,checked=0,approve=false;
  const range={start:{line:1},end:{line:1},isEqual:r=>r===range};
  const editor={document:{version:1,getText:()=> '...'},selection:range,edit:async()=>{edits++;return true;}};
  const localTask={...task,variables:['items']};
  async function run(text,expected,invalid=false) {
    const packet={key:'q',status:'changed',evidence:{...evidence,signature:text}};
    const api={validateSelection:async()=>true,contextForActiveEditor:async()=>packet,
      validateCall:async(k,call)=>{checked++;assert.equal(k,task.key);assert.equal(call,expected);return !invalid;}};
    return draft({window:{activeTextEditor:editor}},api,{editor,range,packet,format:'map',task:localTask,
      chooseModel:async()=>{picks++;return name;},authorize:async()=>{sends++;return false;},
      approve:async(call,local)=>{assert.ok(local);assert.equal(call,expected);return approve;}});
  }
  const declined=await run('api(value, mode=...)','api(value=items)');
  assert.equal(declined.applied,false);
  assert.equal(declined.action,'local_map');
  assert.equal(declined.inputTokens+declined.outputTokens,0);
  assert.equal(edits,0);
  approve=true;
  assert.ok((await run('api(value, /, *, scale=...)','api(items)')).applied);
  assert.ok((await run('api(value=..., *, raw)','api(raw=items)')).applied);
  assert.equal((await run('api(value)','api(value=items)',true)).reason,'UNBINDABLE_CALL');
  assert.equal(checked,6);
  assert.equal(edits,2);
  assert.equal(picks+sends+trace.length,0);
  for(const text of ['api(a=..., b=...)','api(a, *args)','api(value, **rest)']) {
    assert.ok((await run(text)).cancelled);
  }
  assert.equal(picks,3);
  assert.equal(sends,3);
  assert.equal(trace.length,0);
});

test('a proposal sends one pinned loopback tags check and one deterministic non-streaming call',async t=>{
  const trace=mockChat(t,()=>success(write));
  const result=await propose(options);
  assert.deepEqual(trace.map(e=>[e.options.method,e.options.path]),[['GET','/api/tags'],['POST','/api/chat']]);
  assert.equal(trace[0].body,null);
  for (const {options:o} of trace) {
    assert.equal(o.hostname,'127.0.0.1');
    assert.equal(o.port,4321);
    assert.equal(o.protocol,'http:');
    assert.equal(o.socketPath,undefined);
    assert.ok(o.agent instanceof http.Agent);
    assert.equal(o.headers.Authorization,undefined);
  }
  const payload=JSON.parse(trace[1].body);
  assert.equal(payload.stream,false);
  assert.equal(payload.model,name);
  assert.deepEqual(payload.options,{temperature:0.2,seed:30101,num_predict:112,num_ctx:4096,num_gpu:99,num_thread:4});
  assert.equal(payload.messages.length,2);
  assert.equal(result.code,write.code);
  assert.equal(result.action,'write');
  assert.equal(result.inputTokens+result.outputTokens,141);
  assert.ok(result.modelMs>=0);
  assert.equal(result.requestHash,createHash('sha256').update(trace[1].body).digest('hex'));
});

test('draft revalidates selection, freshness and binding before preview and after approval', async t=>{
  const {draft}=require('./workflow.cjs');
  const trace=mockChat(t,()=>success(write));
  let selection=true, fresh=true, valid=true, authorized=0, approvals=0;
  let edit, after=()=>{};
  const range={start:{line:1},end:{line:1},isEqual:()=>selection};
  const editor={document:{version:1,getText:()=> 'quota(items, maximum)'},selection:range,
    edit:async change=>{change({replace:(_,call)=>{edit=call;}});return true;}};
  const api={validateSelection:async()=>selection,validateCall:async()=>valid,
    contextForActiveEditor:async()=>fresh?current:undefined};
  const invoke=()=>draft({window:{activeTextEditor:editor}},api,{...options,editor,range,
    authorize:async()=>{authorized++;return true;},approve:async()=>{approvals++;after();return true;}});
  selection=false;
  await assert.rejects(invoke(),/SELECT_ONE_CALL/);
  assert.equal(authorized+trace.length,0);
  selection=true;
  valid=false;
  const rejected=await invoke();
  assert.equal(rejected.reason,'UNBINDABLE_CALL');
  assert.equal(rejected.inputTokens+rejected.outputTokens,141);
  assert.equal(approvals,0);
  for (const change of [()=>{selection=false;},()=>{fresh=false;},()=>{valid=false;}]) {
    selection=valid=fresh=true;
    after=change;
    assert.equal((await invoke()).reason,'CONTEXT_CHANGED');
    assert.equal(edit,undefined);
  }
  after=()=>{};
  valid=fresh=selection=true;
  assert.equal((await invoke()).applied,true);
  assert.equal(edit,'quota(items, limit=maximum)');
});

test('unavailable or untrusted inputs, stopped requests and URL-like ports cannot send any bytes',async t=>{
  const events=offline(t,()=>({}));
  const invalid=[
    ...['disabled','unavailable','retired','not_found','paused','unknown'].map(status=>({packet:{...eligible,status}})),
    {authorized:false},{authorized:undefined},{authorized:'true'},{authorized:1},
    {paused:true},{packet:{...current,paused:true}},{task:{...task,authorized:false}},
    {port:0},{port:65536},{port:1.2},{port:'11434'},{port:'http://localhost:11434'},
    {model:'another:7b'},{model:'qwen2.5-coder:7b-cloud'},{model:'qwen3:cloud'},
    {seed:NaN},{seed:-5},{format:'answer'},{signal:AbortSignal.abort()},
    {task:{...task,variables:['items','items']}},{task:{...task,variables:['self','True']}},
    {task:{...task,variables:['items','api']}},{task:{...task,request:'\n'}},{packet:{...current,key:'other'}},
    {packet:{...current,evidence:{...evidence,sourceId:'symbol:policy.py#different'}}},
    {packet:{...eligible,status:'changed',evidence}},{packet:{status:'changed'}},{packet:eligible,format:'map'},
    {packet:{...eligible,example:'api(items, limit=getSecret())'}},
    ...['api(a,a)','api(x, /, /)','api(x, *)','api(**kw, x)','api(key="sensitive")','api(one=..., two)','api(a,,b)']
      .map(signature=>({packet:{...current,evidence:{signature}}})),
  ];
  for (const amendments of invalid) {
    const result=await propose({...options,...amendments});
    assert.equal(result.action,'abstain',JSON.stringify(amendments));
    assert.equal(result.code,null);
    assert.equal(result.requestHash,'');
  }
  assert.equal(events.length,0);
});

test('reject absent, mismatched, remote, duplicate or renamed models before the chat request',async t=>{
  let catalog;
  const trace=offline(t,()=>catalog);
  for(const models of [[],[{name,digest:'0'.repeat(64)}],[{name,digest,remote_host:'nonlocal'}],
      [{name,digest,remote_model:'another:tag'}],[{name,digest},{name,digest}],[{name:'private/'+name,digest}]]) {
    catalog={models};
    const result=await propose(options);
    assert.equal(result.reason,'MODEL_NOT_VERIFIED');
    assert.equal(result.action,'abstain');
    assert.equal(result.requestHash,'');
  }
  assert.ok(trace.every(r=>r.options.path==='/api/tags'));
});

test('reject redirects, unbounded bodies, mid-transfer aborts and network failures without reflecting diagnostics',async t=>{
  let value;
  const events=offline(t,()=>value);
  for (const [step,reason] of [
    [{status:302,headers:{location:'untrusted'}},'LOCAL_HTTP_ERROR'],
    [{status:400,raw:'private local path'},'LOCAL_HTTP_ERROR'],
    [{error:true},'LOCAL_SERVICE_ERROR'],[{raw:'private local path'},'MALFORMED_RESPONSE'],
    [{headers:{'content-length':'2000000'}},'RESPONSE_LIMIT'],
    [{raw:'x'.repeat(1024*1024+1)},'RESPONSE_LIMIT'],
  ]) {
    value=step;
    const result=await propose(options);
    assert.equal(result.reason,reason);
    assert.doesNotMatch(JSON.stringify(result),/private|untrusted/);
    assert.equal(events.at(-1).destroyed,true);
  }
  const controller=new AbortController();
  value={...tags,abort:()=>controller.abort()};
  assert.equal((await propose({...options,signal:controller.signal})).reason,'CANCELLED');
  assert.ok(events.every(e=>e.options.path==='/api/tags'));
});

test('enforce an absolute timeout on a hanging chat and release the request',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const trace=mockChat(t,()=>({hang:true}));
  const result=propose(options);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(trace.length,2);
  t.mock.timers.tick(120001);
  const response=await result;
  assert.equal(response.reason,'TIMEOUT');
  assert.equal(response.action,'abstain');
  assert.equal(trace[1].destroyed,true);
});

test('only an eligible, repeatable prior can be reused, independent of case labels',async t=>{
  const trace=mockChat(t,()=>success({action:'reuse',code:''}));
  assert.equal((await propose({...options,packet:{...eligible,example:'quota(items, limit=maximum)'}})).code,write.code);
  for(const input of [
    {packet:{status:'changed',evidence}},{packet:current},
    {packet:eligible,task:{...task,intent:'adapt'}},
    {packet:{...eligible,example:'api(inputs, limit=maximum)'}},
  ]){
    const result=await propose({...options,...input});
    assert.equal(result.action,'invalid');
    assert.equal(result.code,null);
    assert.deepEqual(JSON.parse(trace.at(-1).body).format.properties.action.enum,['write']);
  }
  assert.equal((await propose({...options,packet:eligible})).action,'reuse');
});

test('write rejects malformed or nontrivial expressions and counts failed generations',async t=>{
  let answer;
  mockChat(t,()=>success(answer));
  for(const code of [
    'api(get(), limit=maximum)','other(items,maximum)','api.method(items,maximum)','api(items, 3)',
    'api(items, "maximum")','api(items, maximum=maximum);print(items)','api(items, maximum) # comment',
    'api(items,\\nmaximum)','api(items,\nmaximum)','api(items, limit=items)','api(items, limit=missing)',
    'api(items)','api(*items, maximum)','api(items, **maximum)','api(limit=items, limit=maximum)',
    'api(limit=maximum,items)','api(items,,maximum)','api(items, class=maximum)','api(items,limit=maximum).__name__',
  ]) {
    answer={action:'write',code};
    const r=await propose(options);
    assert.equal(r.action,'invalid',code);
    assert.equal(r.code,null);
    assert.equal(r.inputTokens,120);
    assert.equal(r.outputTokens,21);
  }
  for (const output of [
    '{"action":"write","code":"old","code":"api(items,maximum)"}',
    '{"action":"write","code":"old","cod\\u0065":"api(items,maximum)"}',
    'null','{', {action:'write',code:write.code,text:'extra'},
  ]) {
    answer=output;
    assert.equal((await propose(options)).action,'invalid');
  }
});

test('token accounting survives truncation or a wrong response model; errors use fixed codes',async t=>{
  let overrides;
  mockChat(t,()=>success(write,overrides));
  for(const [change,reason] of [
    [{done:false},'INCOMPLETE'],[{done_reason:'length'},'INCOMPLETE'],[{eval_count:113},'INCOMPLETE'],
    [{prompt_eval_count:4090},'INCOMPLETE'],[{model:'other'},'MODEL_MISMATCH'],
    [{eval_count:'unknown'},'BAD_USAGE'],[{prompt_eval_count:null},'BAD_USAGE'],
  ]){
    overrides=change;
    const result=await propose(options);
    assert.equal(result.action,'invalid');
    assert.equal(result.code,null);
    assert.equal(result.reason,reason);
    assert.ok(result.inputTokens>0 || result.outputTokens>0);
  }
});

test('mapped decisions obey positional-only and keyword-only syntax and ignore undisclosed metadata',async t=>{
  const trace=mockChat(t,()=>success({maximum:'count',items:'data'},{model:second.name}));
  const s='api(data, /, optional=..., *, count, **kwargs)';
  const input={...options,model:second.name,format:'map',task:{...task,note:'do-not-send',newCall:'do-not-send'}};
  const plain={...current,evidence:{signature:s},flags:['do-not-send']};
  const controls=await propose({...input,packet:plain});
  const withPrior=await propose({...input,packet:{...eligible,evidence:{signature:s}}});
  assert.equal(controls.action,'map');
  assert.equal(controls.code,'api(items, count=maximum)');
  assert.equal(withPrior.code,controls.code);
  const [a,b]=[trace[1],trace[3]].map(e=>JSON.parse(e.body));
  assert.deepEqual(a.format,b.format);
  assert.deepEqual(a.format.properties.items.enum,['data','optional','count']);
  assert.doesNotMatch(trace[1].body,/do-not-send|quota\.py|policy\.py/);
  b.messages[1].content=b.messages[1].content.replace('\nPrevious example: '+eligible.example,'');
  assert.deepEqual(a,b);
});

test('mapped varargs accept one directly mapped surplus variable only after all leading positions',async t=>{
  let answer={items:'data',maximum:'values'};
  mockChat(t,()=>success(answer));
  const testMap=signature=>propose({...options,format:'map',packet:{...current,evidence:{signature}}});
  assert.equal((await testMap('api(data,*values, **extras)')).code,'api(items, maximum)');
  assert.equal((await testMap('api(data, optional=..., *values)')).reason,'POSITIONAL_GAP');
  assert.equal((await testMap('api(data, *, count, values=...)')).reason,'MISSING_PARAMETER');
  answer={items:'data',maximum:'extras'};
  assert.equal((await testMap('api(data, *values, **extras)')).reason,'INVALID_MAP');
  answer={items:'data',maximum:'data'};
  assert.equal((await testMap('api(data, values)')).reason,'INVALID_MAP');
  answer={items:'data'};
  assert.equal((await testMap('api(data, values)')).reason,'INVALID_MAP');
  answer={items:'data',maximum:'values'};
  assert.equal((await testMap('api(data, second=..., values=..., /)')).reason,'POSITIONAL_GAP');
});
