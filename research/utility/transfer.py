"""Exploratory cross-request generalization. This process never reads transfer labels during inference."""
from __future__ import annotations
import argparse,json,os,random,time
from pathlib import Path
import local_model
from local_model import MODELS,LocalModel
from run_agent import HERE,sha,safe_answer

ARMS=['none','version','m4','review','current','plus']
SYSTEM="""You maintain a Python adapter. The exact function is already bound to the local variable api. It is NOT a module. Produce one JSON action. Accuracy comes first; avoid needless reads. Inspect the CURRENT declaration if you need parameter names. A past example, if present, was for a DIFFERENT requirement and used other variables. It may be out of date. Do not copy it. Use every variable from the new request exactly once. Do not add constants, imports, attributes, a receiver, additional variables, quotes, unpacking or surrounding code.
Tool formats:
{"action":"inspect","code":""} requests the current declaration if not shown.
{"action":"write","code":"api(x, limit=y)"} writes your own call (syntax example for x and y only)."""
PLAN=HERE/'data/order-transfer.json'
LABELS=HERE/'data/transfer.json'
def tasks():
    assert sha(LABELS.read_bytes())=='e09a633951242a38490a893a6289177cea4d55212d8f5fe884e3a20c6e0e0811'
    return {q['parent']:q for q in json.loads(LABELS.read_bytes())}

def freeze(menu,outfile):
    view=json.loads(menu.read_bytes())
    assert sha(menu.read_bytes())=='599b5aa41b76ee642a8873fb76b5670b95fb78556e1b12c76d9a4cde253c4a61'
    material={}
    for key,task in tasks().items():
        assert not set(task['variables'])&set(view[key]['variables'])
        material[key]={**view[key],'variables':task['variables'],'request':task['request']}
    assert len(material)==32
    plan=[]
    ids=sorted(material)
    clients=ids[:]
    random.Random(58012).shuffle(clients)
    for b,(m,seed) in enumerate([(1,291205),(0,291205),(0,291206),(1,291206)]):
        rng=random.Random(4753+b)
        sequence=ids[:]
        rng.shuffle(sequence)
        for j,key in enumerate(sequence):
            if j%len(ARMS)==0:
                base=ARMS[:]
                offsets=list(range(len(base)))
                rng.shuffle(offsets)
                rng.shuffle(base)
            offset=offsets[j%len(ARMS)]
            variables=material[key]['variables'][:]
            random.Random(str((key,seed))).shuffle(variables)
            client=['node','python'][(clients.index(key)+m+int(seed==291206))%2]
            for arm in base[offset:]+base[:offset]:
                plan.append(dict(model=MODELS[m],seed=seed,client=client,block=b,index=len(plan),
                                 id=key,arm=arm,variables=variables))
    assert len(plan)==768
    for path,payload in [(PLAN,plan),(outfile,material)]:
        data=(json.dumps(payload,sort_keys=True,separators=(',',':'))+'\n').encode()
        if path.exists():assert path.read_bytes()==data
        else:path.write_bytes(data)
        print(len(payload),sha(data))


def route(r,item):
    arm=r['arm']
    gated=arm in ('m4','review','plus')
    gate='m4' if arm=='m4' else 'review'
    deliver=arm=='version' or (gated and item['decisions'][gate][r['client']])
    return deliver, gated and not deliver and arm!='plus', arm in ('current','plus')

def task_prompt(r,item,delivered,hint,view):
    order=', '.join(r['variables'])
    msg=('Target: '+item['repo']+' release '+item['targetVersion']+', callable '+item['symbol']+
         '.\nNew request: '+item['request']+'\nAvailable new variables: '+order+
         '.\nComplete the return expression: def adapt(api, '+order+'): return ...')
    if delivered:msg+='\nExample for another task in '+item['sourceVersion']+': '+item['oldCall']
    if hint:msg+='\nPrior example withheld after a source change. Check the current declaration.'
    if view:msg+='\nCurrent declaration (optional defaults abbreviated): '+item['signature']
    return msg+'\nAvailable actions: '+('write' if view else 'inspect, write')+'. Your code must start with api( when writing.'

def perform(model,r,item):
    t0=time.perf_counter()
    delivered,hint,auto=route(r,item)
    view=auto
    calls=[]
    for step in range(2):
        msg=task_prompt(r,item,delivered,hint,view)
        action,code,metrics=model.ask(msg,['write'] if view else ['inspect','write'],r['seed']+step*1101)
        calls.append(dict(metrics,action=action,requestHash=sha((SYSTEM+'\n'+msg).encode())))
        if action!='inspect':break
        assert not view
        view=True
    return dict(r,delivered=delivered,hint=hint,autoRead=auto,read=view,calls=calls,action=action,code=safe_answer(code),
                outputHash=sha(code.encode()),elapsedMs=round((time.perf_counter()-t0)*1000,3))

def run(args):
    local_model.SYSTEM=SYSTEM
    plan=json.loads(PLAN.read_bytes())
    menu=json.loads(args.menu.read_bytes())
    cfg=json.loads(args.host.read_bytes())
    assert len(plan)==768 and len(menu)==32
    dest=args.run
    dest.mkdir(parents=True,exist_ok=True)
    seal=dict(models=cfg['models'],ollama=cfg['version'],menu=sha(args.menu.read_bytes()),design=sha(PLAN.read_bytes()),
              modelDriver=sha((HERE/'local_model.py').read_bytes()),loop=sha(Path(__file__).read_bytes()))
    lock=dest/'design.json'
    if lock.exists(): assert json.loads(lock.read_bytes())==seal
    else:lock.write_text(json.dumps(seal,indent=2))
    path=dest/'attempts.jsonl'
    prior=[] if not path.exists() else [json.loads(s) for s in path.read_bytes().splitlines()]
    for i,r in enumerate(prior):assert all(r[k]==v for k,v in plan[i].items())
    print('resume',len(prior),'of',len(plan),flush=True)
    worker=None
    try:
        with path.open('a',encoding='utf8',newline='\n') as out:
            for r in plan[len(prior):]:
                if (dest/'pause').exists():break
                if not worker or worker.model!=r['model']:
                    if worker:worker.unload()
                    worker=LocalModel(args.host,r['model'])
                    worker.ask('Write a call api(data) where data is a single positional value.',['write'],7)
                    info=worker.resident()
                    assert info['gpuBytes']>=3900000000
                    with (dest/'startup.jsonl').open('a') as status:print(json.dumps(dict(startIndex=r['index'],**info)),file=status)
                    print('ready',info,flush=True)
                try:result=perform(worker,r,menu[r['id']])
                except Exception as exc:
                    with (dest/'interruptions.jsonl').open('a') as log:print(json.dumps(dict(index=r['index'],error=type(exc).__name__)),file=log)
                    raise
                out.write(json.dumps(result,separators=(',',':'))+'\n')
                out.flush()
                if (r['index']+1)%24==0:
                    os.fsync(out.fileno())
                    print('progress',r['index']+1,'of',len(plan),flush=True)
                time.sleep(.20)
    finally:
        if worker:worker.unload()

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--freeze',action='store_true')
    for name in ('menu','host','run','out'):parser.add_argument('--'+name,type=Path)
    options=parser.parse_args()
    if options.freeze:freeze(options.menu,options.out)
    else:run(options)
