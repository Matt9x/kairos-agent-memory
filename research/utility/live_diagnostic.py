"""A separate comparison of agent choice, host-initiated bound delivery and direct reading."""
import argparse,asyncio,contextlib,json,os,random,subprocess,tempfile,time
from pathlib import Path
import local_model
from local_model import MODELS,LocalModel
from live_plan import SEED,design
from prepare import sdk,clean_env,elapsed,tasks,HERE
from live import write_evidence,read_current
from run_agent import sha, safe_answer

PLAN=HERE/'data/order-live-followup.json'
ARMS=['current','optional','prefetch']
def allocation():
    original=design()
    ids=sorted({r['id'] for r in original})
    plan=[]
    assert len(ids)==24
    for m,model in enumerate(MODELS):
        rng=random.Random(602+m)
        seq=ids[:]
        rng.shuffle(seq)
        for i,key in enumerate(seq):
            if i%3==0:
                arms=ARMS[:]
                rng.shuffle(arms)
                rot=[0,1,2]
                rng.shuffle(rot)
            offset=rot[i%3]
            clients=['node','python']
            if i%2:clients.reverse()
            for client in clients:
                for arm in arms[offset:]+arms[:offset]:
                    plan.append(dict(id=key,client=client,model=model,arm=arm,index=len(plan),seed=SEED,
                                     recallFirst=(ids.index(key)+m)%2==0))
    assert len(plan)==288
    return plan


def instructions(first):
    tools=['recall: obtain a prior usage example if eligible. The old example might no longer apply.',
           'inspect: obtain the current parameter declaration. You must infer the intended argument mapping.']
    if not first:tools.reverse()
    return ('You maintain a Python adapter. Select one available action as JSON. The callable api is already bound. '
            'Optimize for correctness, then avoid unnecessary work. Each lookup is available at most once. '
            'For a lookup or reuse leave the code field empty.\n'+'\n'.join(tools)+
            '\nreuse: return the available previous example verbatim.\nwrite: provide a call using every listed variable once. '
            'Output only api(...) inside the code field. No constants, imports, attributes or unpacking. '
            'Example format for inputs x and y: {"action":"write","code":"api(x, limit=y)"}. Only use the listed actions.')

def menu(row,invoked,hint,prior,current):
    allowed=[]
    if row['arm']=='optional' and not invoked and not current:allowed.append('recall')
    if not current:allowed.append('inspect')
    if not row['recallFirst']:allowed.reverse()
    if prior:allowed.append('reuse')
    return allowed+['write']

def message(t,allowed,prior,hint,view):
    text=('Target: '+t['repo']+' release '+t['new']['tag']+', callable '+t['symbol']+
          '.\nIssue: '+t['request']+'\nLocal variables: '+', '.join(t['variables'])+
          '.\nComplete the return expression: def adapt(api, '+', '.join(t['variables'])+'): return ...')
    if prior:text+='\nPrior example at '+t['old']['tag']+': '+prior
    if hint:text+='\nEvidence changed. Prior example withheld.'
    if view:text+='\nCurrent declaration (optional defaults abbreviated): '+view
    return text+'\nAvailable actions: '+', '.join(allowed)+'. Your code must start with api( when writing.'


async def play(t,r,engine,args):
    start=time.perf_counter()
    history=[]
    cost={k:0.0 for k in ['initMs','writeMs','recallMs','inspectMs']}
    prior=view=None
    invoked=hint=False
    arm=r['arm']
    system=instructions(r['recallFirst'])
    local_model.SYSTEM=system
    async with contextlib.AsyncExitStack() as stack:
        if arm!='current':
            home=Path(stack.enter_context(tempfile.TemporaryDirectory(dir=args.run.resolve()))).resolve()
            repo=home/'repo'
            repo.mkdir()
            subprocess.run(['git','init','-q'],cwd=repo,env=clean_env(),check=True,timeout=15)
            mcp=await stack.enter_async_context(sdk(r['client'],repo,home/'memory.sqlite',None))
            cost['initMs']=elapsed(start)
            path=repo/'binding.json'
            now=time.perf_counter()
            write_evidence(path,t,'old',args.cache,'review')
            old=await mcp('memory_remember',dict(claimId='record',policy='grounded',
                      statement='kcprior '+t['oldCall'],sources=['file:binding.json']))
            assert old['eligible'] and old['status']=='confirmed'
            cost['writeMs']=elapsed(now)
        async def retrieve():
            nonlocal prior,hint,invoked
            assert arm!='current' and not invoked
            invoked=True
            now=time.perf_counter()
            write_evidence(path,t,'new',args.cache,'review')
            res=await mcp('memory_recall',dict(query='kcprior',limit=5))
            cost['recallMs']=elapsed(now)
            assert res['syncSummary'] is not None and len(res['hits'])+len(res['staleHints'])==1
            if res['hits']:
                prior=res['hits'][0]['statement'].removeprefix('kcprior ')
                assert prior==t['oldCall']
            else:
                hint=True
                assert t['oldCall'] not in json.dumps(res)
        def inspect():
            nonlocal view
            assert view is None
            now=time.perf_counter()
            view=read_current(t,args.cache)
            cost['inspectMs']=elapsed(now)
        if arm=='prefetch':await retrieve()
        if arm=='current' or hint:inspect()
        for step in range(3):
            allowed=menu(r,invoked,hint,prior,view)
            p=message(t,allowed,prior,hint,view)
            a,code,metrics=await asyncio.to_thread(engine.ask,p,allowed,r['seed']+step*1101)
            history.append(dict(metrics,action=a,requestHash=sha((system+'\n'+p).encode())))
            if a=='recall':await retrieve()
            elif a=='inspect':inspect()
            else:
                if a=='reuse':
                    assert prior
                    code=prior
                break
    assert a in ['write','reuse','invalid']
    return dict(r,invoked=invoked,delivered=bool(prior),hint=hint,read=bool(view),action=a,
                reused=a=='reuse',calls=history,code=safe_answer(code),outputHash=sha(code.encode()),
                elapsedMs=elapsed(start),**cost)

async def run(args):
    plan=allocation()
    assert plan==json.loads(PLAN.read_bytes())
    index={t['id']:t for t in tasks() if t['split']=='test'}
    cfg=json.loads(args.host.read_bytes())
    args.run.mkdir(exist_ok=True,parents=True)
    seal=dict(models=cfg['models'],version=cfg['version'],plan=sha(PLAN.read_bytes()),
              drivers={f:sha((HERE/f).read_bytes()) for f in ('live_diagnostic.py','live.py','local_model.py','prepare.py',
                                                               'sdk.mjs','binding.py','run_agent.py')})
    lock=args.run/'design.json'
    if lock.exists():assert json.loads(lock.read_bytes())==seal
    else:lock.write_text(json.dumps(seal,indent=2))
    path=args.run/'attempts.jsonl'
    prior=[] if not path.exists() else [json.loads(s) for s in path.read_bytes().splitlines()]
    for i,r in enumerate(prior):assert all(r[k]==v for k,v in plan[i].items())
    engine=None
    try:
        with path.open('a',encoding='utf8',newline='\n') as out:
            for r in plan[len(prior):]:
                if (args.run/'pause').exists():break
                if not engine or r['model']!=engine.model:
                    if engine:engine.unload()
                    local_model.SYSTEM=instructions(True)
                    engine=LocalModel(args.host,r['model'])
                    engine.ask('Write a call api(data) where data is a single positional value.',['write'],7)
                    info=engine.resident()
                    print('ready',info,flush=True)
                    assert info['gpuBytes']>=3900000000
                    with (args.run/'startup.jsonl').open('a') as status:
                        print(json.dumps(dict(startIndex=r['index'],**info)),file=status)
                try:result=await play(index[r['id']],r,engine,args)
                except Exception as e:
                    with (args.run/'interruptions.jsonl').open('a') as status:
                        print(json.dumps(dict(index=r['index'],error=type(e).__name__)),file=status)
                    raise
                out.write(json.dumps(result,separators=(',',':'))+'\n')
                out.flush()
                if (r['index']+1)%12==0:
                    os.fsync(out.fileno())
                    print('progress',r['index']+1,'of',len(plan),flush=True)
    finally:
        if engine:engine.unload()

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('--freeze',action='store_true')
    for arg in ('host','run','cache'):p.add_argument('--'+arg,type=Path)
    options=p.parse_args()
    if options.freeze:
        payload=(json.dumps(allocation(),separators=(',',':'))+'\n').encode()
        if PLAN.exists():assert payload==PLAN.read_bytes()
        else:PLAN.write_bytes(payload)
        print(len(allocation()),sha(payload))
    else:asyncio.run(run(options))
