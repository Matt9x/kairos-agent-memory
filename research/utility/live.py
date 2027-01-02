"""A live tool choice changes which local operation executes. No credentialed providers."""
from __future__ import annotations
import argparse, asyncio, contextlib, hashlib, json, os, subprocess, tempfile, time
from pathlib import Path

import local_model
from binding import declared, signature
from live_plan import design
from prepare import HERE, ROOT, sdk, tasks, source, make_evidence, clean_env, elapsed
from run_agent import safe_answer, sha

SYSTEM=local_model.SYSTEM+"""
Another optional action is {"action":"recall","code":""}. If available, it asks a project memory tool for a relevant past example. It may have no usable record; inspect can then read the current parameter list. A previous example is not proof of runtime behavior. You can call each tool at most once. Only the listed actions are currently available."""

def read_current(t,cache):
    return signature(declared(source(t,'new',cache),t['symbol']))

def request(item,allowed,prior,blocked,view):
    p=('Target: '+item['repo']+' release '+item['new']['tag']+', callable '+item['symbol']+
       '.\nIssue: '+item['request']+'\nLocal variables: '+', '.join(item['variables'])+
       '.\nComplete the return expression: def adapt(api, '+', '.join(item['variables'])+'): return ...')
    if prior:p+='\nPrior example at '+item['old']['tag']+': '+prior
    if blocked:p+='\nEvidence changed. Prior example withheld. Check the current declaration.'
    if view:p+='\nCurrent declaration (optional defaults abbreviated): '+view
    return p+'\nAvailable actions: '+', '.join(allowed)+'. Your code must start with api( when writing.'

def write_evidence(path,item,era,cache,arm):
    content=make_evidence(item,era,cache,arm)
    if content is None:
        if era=='old':raise ValueError('missing old evidence')
        path.unlink()
    else:path.write_bytes(content.encode())

async def live_episode(item,row,engine,cache,m4,scratch):
    timing={'initMs':0.,'writeMs':0.,'recallMs':0.,'inspectMs':0.}
    arm=row['arm']
    calls=[]
    prior=None
    blocked=False
    current=None
    offered=arm in ('m4','review')
    invoked=False
    times=time.perf_counter()
    async with contextlib.AsyncExitStack() as stack:
        if offered:
            home=Path(stack.enter_context(tempfile.TemporaryDirectory(prefix='task-',dir=scratch))).resolve()
            repo=home/'repo'
            repo.mkdir()
            subprocess.run(['git','init','-q'],cwd=repo,check=True,env=clean_env(),timeout=15)
            anchor='symbol:upstream.py#'+item['symbol'] if arm=='m4' else 'file:binding.json'
            path=repo/('upstream.py' if arm=='m4' else 'binding.json')
            call=await stack.enter_async_context(sdk(row['client'],repo,home/'db.sqlite',m4 if arm=='m4' else None))
            timing['initMs']=elapsed(times)
            start=time.perf_counter()
            write_evidence(path,item,'old',cache,arm)
            record=await call('memory_remember',dict(claimId='record',policy='grounded',statement='kcprior '+item['oldCall'],sources=[anchor]))
            assert record['eligible'] and record['status']=='confirmed'
            timing['writeMs']=elapsed(start)
        if arm=='current':
            start=time.perf_counter()
            current=read_current(item,cache)
            timing['inspectMs']=elapsed(start)
        for step in range(3):
            allowed=[]
            if offered and not current and not invoked:allowed.append('recall')
            if current is None:allowed.append('inspect')
            if prior:allowed.append('reuse')
            allowed.append('write')
            message=request(item,allowed,prior,blocked,current)
            action,code,cost=await asyncio.to_thread(engine.ask,message,allowed,row['seed']+step*1101)
            calls.append(dict(cost,action=action,requestHash=sha((SYSTEM+'\n'+message).encode())))
            if action=='recall':
                assert offered and not invoked
                invoked=True
                start=time.perf_counter()
                write_evidence(path,item,'new',cache,arm)
                result=await call('memory_recall',dict(query='kcprior',limit=5))
                timing['recallMs']=elapsed(start)
                assert result['syncSummary'] is not None
                assert len(result['hits'])+len(result['staleHints'])==1
                if result['hits']:
                    prior=result['hits'][0]['statement'].removeprefix('kcprior ')
                    assert prior==item['oldCall']
                else:
                    blocked=True
                    assert item['oldCall'] not in json.dumps(result)
            elif action=='inspect':
                assert current is None
                start=time.perf_counter()
                current=read_current(item,cache)
                timing['inspectMs']=elapsed(start)
            else:
                if action=='reuse':
                    assert prior
                    code=prior
                break
    assert action in ('write','reuse','invalid')
    return dict(row,offered=offered,invoked=invoked,delivered=bool(prior),hint=blocked,read=bool(current),
                reused=action=='reuse',calls=calls,action=action,code=safe_answer(code),
                outputHash=sha(code.encode()),**timing,elapsedMs=elapsed(times))


async def main(args):
    plan=design()
    design_path=HERE/'data/order-live.json'
    assert plan==json.loads(design_path.read_bytes())
    local_model.SYSTEM=SYSTEM
    index={t['id']:t for t in tasks() if t['split']=='test'}
    m4=args.baseline.resolve()
    assert subprocess.check_output(['git','-C',str(m4),'rev-parse','HEAD'],text=True).strip()=='d0f44e056bb1820eb2be623e4bd8ef6d55fe1e28'
    assert not subprocess.check_output(['git','-C',str(m4),'status','--porcelain','--untracked-files=no'])
    run=args.run.resolve()
    run.mkdir(exist_ok=True,parents=True)
    conf=json.loads(args.host.read_bytes())
    seal=dict(models=conf['models'],version=conf['version'],plan=sha(design_path.read_bytes()),
              drivers={f:sha((HERE/f).read_bytes()) for f in ('live.py','live_plan.py','local_model.py','prepare.py','sdk.mjs','binding.py','run_agent.py')})
    lock=run/'design.json'
    if lock.exists():assert json.loads(lock.read_bytes())==seal
    else:lock.write_text(json.dumps(seal,indent=2))
    log=run/'attempts.jsonl'
    old=[] if not log.exists() else [json.loads(raw) for raw in log.read_bytes().splitlines()]
    for i,r in enumerate(old):assert all(r[k]==v for k,v in plan[i].items())
    print('resume',len(old),'of',len(plan),flush=True)
    engine=None
    try:
        with log.open('a',encoding='utf8',newline='\n') as out:
            for row in plan[len(old):]:
                if (run/'pause').exists():break
                if not engine or engine.model!=row['model']:
                    if engine:engine.unload()
                    engine=local_model.LocalModel(args.host,row['model'])
                    engine.ask('Write a call api(data) where data is a single positional value.',['write'],7)
                    live=engine.resident()
                    print('ready',live,flush=True)
                    with (run/'startup.jsonl').open('a') as status:print(json.dumps(dict(startIndex=row['index'],**live)),file=status)
                    if live['gpuBytes']<3_900_000_000:raise RuntimeError('low GPU residency')
                try:res=await live_episode(index[row['id']],row,engine,args.cache,m4,run)
                except Exception as e:
                    with (run/'interruptions.jsonl').open('a') as status:
                        print(json.dumps(dict(index=row['index'],error=type(e).__name__)),file=status)
                    raise
                out.write(json.dumps(res,separators=(',',':'))+'\n')
                out.flush()
                if (row['index']+1)%12==0:
                    os.fsync(out.fileno())
                    print('progress',row['index']+1,'of',len(plan),flush=True)
    finally:
        if engine:engine.unload()

if __name__=='__main__':
    ap=argparse.ArgumentParser()
    for name in ('cache','baseline','host','run'):ap.add_argument('--'+name,required=True,type=Path)
    asyncio.run(main(ap.parse_args()))
