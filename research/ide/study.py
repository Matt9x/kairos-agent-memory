"""Isolated VS Code session pairs. No judge or expected outputs enter the extension host."""
from __future__ import annotations
import argparse,hashlib,json,os,random,sys,time
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
from vscode_lab import paired,put,load,sha,HERE,ROOT
sys.path.insert(0,str(HERE.parent/'utility'))
from local_model import LocalModel,MODELS

ARMS=['current','symbol','binding','mapped','mapped_plus']
FROZEN='f97947959b779f498f42215365e3bba776f1aa4a1a44122e3891a94f88146853'
PLAN=HERE/'order.json'

def allocation():
    assert sha((HERE/'cases.json').read_bytes())==FROZEN
    cases=load(HERE/'cases.json')['cases']
    arms=[]
    for block,(model,seed) in enumerate([(0,30101),(1,30101),(1,30102),(0,30102)]):
        rng=random.Random(35142+block)
        keys=[x['id'] for x in cases if x['category']!='native']
        assert len(keys)==len(set(keys))==24
        rng.shuffle(keys)
        policies=ARMS[:]
        order=list(range(5))
        rng.shuffle(policies)
        rng.shuffle(order)
        for pos,i in enumerate(order):
            items=[{'id':key,'arm':policies[(j+i)%5]} for j,key in enumerate(keys)]
            rng.shuffle(items)
            arms.append({'pair':len(arms)+1,'block':block,'model':MODELS[model],'seed':seed,'cases':items})
    assert len({(b['model'],b['seed'],r['arm'],r['id']) for b in arms for r in b['cases']})==480
    return arms

def freeze():
    rows=allocation()
    if PLAN.exists():assert rows==load(PLAN)
    else:put(PLAN,rows)
    print('frozen',sha(PLAN.read_bytes()))

def warm(ready,model):
    engine=LocalModel(ready,model)
    engine.ask('Write a call api(data) where data is the only argument.',['write'],8801)
    live=engine.resident()
    if live['gpuBytes']<3900000000:raise RuntimeError('Low GPU residency')
    print('local model ready',model,live['gpuBytes'],flush=True)
    return engine,live

def material_check(materials):
    index=load(materials/'index.json')
    assert index['manifestSha256']==FROZEN
    assert len(index['cases'])==34
    for item in index['cases']:
        case=materials/item['id']
        for stage,name,kind in [('s1','old','first'),('s2','new','current')]:
            file=case/stage/'policy.py'
            expected=item['snapshots']
            assert (sha(file.read_bytes()) if file.exists() else None)==expected[name]
            assert sha((case/stage/'adapter.py').read_bytes())==expected[kind]
        a,b=load(case/'s1.json'),load(case/'s2.json')
        assert a['key']==item['id']==b['id']==b['key']
        assert a['example'] not in json.dumps(b)

def run(args):
    ready=load(args.host)
    assert ready['cloudOffMessage'] and ready['disabled']
    material_check(args.materials)
    plan=allocation()
    assert plan==load(PLAN)
    if args.probe:
        keys=['k6b83dfb67d','k5a7f39bca6','k4372edfa9b','kb5527d4d47','kba621f7c13']
        plan=[dict(pair=0,block=0,model=MODELS[0],seed=9991,
              cases=[dict(id=k,arm=a) for k,a in zip(keys,['binding','mapped_plus','symbol','current','mapped'])])]
    args.run.mkdir(parents=True,exist_ok=True)
    pin=dict(manifest=FROZEN,order=sha(PLAN.read_bytes()),models=ready['models'],ollama=ready['version'],
             vsix=sha((args.pack/'kairos-call-memory.vsix').read_bytes()),
             harness={p:sha((HERE/p).read_bytes()) for p in ['study.py','extension-runner.cjs','vscode_lab.py']},
             mode='probe' if args.probe else 'paired')
    locked=args.run/'design.json'
    if locked.exists():assert load(locked)==pin
    else:put(locked,pin)
    model=None
    try:
        for block in plan:
            name='pair-%02d'%block['pair']
            if (args.run/'pause').exists():break
            dst=args.run/name
            if (dst/'pair.json').exists():
                assert (dst/'complete.json').exists()
                continue
            if dst.exists():raise RuntimeError('Keep failed attempts separate before resuming: '+name)
            if not model or model.model!=block['model']:
                if model:model.unload()
                model,resident=warm(args.host,block['model'])
                with (args.run/'startup.jsonl').open('a') as f:
                    print(json.dumps(dict(beforePair=block['pair'],**resident)),file=f)
            run=paired(dst,args.pack,args.materials,block['cases'],installed=True,
                     inference={'model':model.model,'port':ready['port'],'seed':block['seed']})
            # Check the collection boundary without giving the actor a scoring channel.
            receive=run['receive']
            assert receive['production'] and len(receive['events'])==len(block['cases'])
            assert all(e['lens'] and e['assistant']['inputTokens']>0 for e in receive['events'])
            put(dst/'complete.json',dict(pair=block['pair'],receipt=sha((dst/'pair.json').read_bytes())))
            print('complete',name,'episodes',len(receive['events']),'extensions',run['seed']['pid'],receive['pid'],flush=True)
    finally:
        if model:model.unload()

if __name__=='__main__':
    p=argparse.ArgumentParser()
    for key in ('host','pack','run','materials'):p.add_argument('--'+key,type=lambda x:Path(x).resolve())
    p.add_argument('--freeze',action='store_true')
    p.add_argument('--probe',action='store_true')
    p.add_argument('--check',action='store_true')
    args=p.parse_args()
    if args.freeze:freeze()
    elif args.check:material_check(args.materials);print('input identity checks passed')
    else:run(args)
