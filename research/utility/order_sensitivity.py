"""Supplement, independent of the pre-registered main contrast. Run only after it finishes."""
from pathlib import Path
import argparse,json,random,os,time
from local_model import MODELS, LocalModel
from run_agent import episode, sha, HERE

ARMS=['none','version','m4','review','current']
DESIGN=HERE/'data/order-sensitivity.json'

def schedule(tasks):
    ids=sorted(t['id'] for t in tasks if t['split']=='test')
    out=[]
    for model,identity in enumerate(MODELS):
        rng=random.Random(70535+model)
        schedule=ids[:]
        rng.shuffle(schedule)
        for j,case in enumerate(schedule):
            if j%5==0:
                base=ARMS[:]
                indices=list(range(5))
                rng.shuffle(base)
                rng.shuffle(indices)
            offset=indices[j%5]
            for arm in base[offset:]+base[:offset]:
                orders=['original','reverse']
                rng.shuffle(orders)
                for order in orders:
                    out.append(dict(id=case,model=identity,seed=291203,client=['node','python'][(ids.index(case)+model)%2],
                                    arm=arm,order=order,block=model,index=len(out)))
    assert len(out)==1320
    return out


def main(args):
    plan=schedule(json.loads((HERE/'data/tasks.json').read_bytes()))
    if not DESIGN.exists() and args.freeze:
        DESIGN.write_bytes((json.dumps(plan,separators=(',',':'))+'\n').encode())
    assert json.loads(DESIGN.read_bytes())==plan
    if args.freeze:
        print(len(plan),sha(DESIGN.read_bytes()))
        return
    menu=json.loads(args.menu.read_bytes())
    assert sha(args.menu.read_bytes())=='599b5aa41b76ee642a8873fb76b5670b95fb78556e1b12c76d9a4cde253c4a61'
    args.run.mkdir(parents=True,exist_ok=True)
    cfg=json.loads(args.host.read_bytes())
    seal={k:sha(path.read_bytes()) for k,path in {'design':DESIGN,'menu':args.menu,'modelDriver':HERE/'local_model.py',
          'loop':HERE/'run_agent.py','sensitivity':Path(__file__)}.items()}
    seal.update(ollama=cfg['version'],models=cfg['models'],split='sensitivity')
    lock=args.run/'design.json'
    if lock.exists():assert json.loads(lock.read_bytes())==seal
    else:lock.write_text(json.dumps(seal,indent=2))
    log=args.run/'attempts.jsonl'
    old=[] if not log.exists() else [json.loads(raw) for raw in log.read_bytes().splitlines()]
    for i,r in enumerate(old):assert all(r[k]==v for k,v in plan[i].items())
    print('resume',len(old),'of',len(plan),flush=True)
    engine=None
    try:
        with log.open('a',encoding='utf8',newline='\n') as out:
            for row in plan[len(old):]:
                if (args.run/'pause').exists():break
                if not engine or engine.model!=row['model']:
                    if engine: engine.unload()
                    engine=LocalModel(args.host,row['model'])
                    engine.ask('Write a call api(data) where data is a single positional value.',['write'],7)
                    live=engine.resident()
                    print('ready',live,flush=True)
                    with (args.run/'startup.jsonl').open('a') as status:
                        print(json.dumps(dict(startIndex=row['index'],**live)),file=status)
                    if live['gpuBytes']<3_900_000_000:raise RuntimeError('low GPU residency')
                task=dict(menu[row['id']])
                if row['order']=='reverse':task['variables']=task['variables'][::-1]
                try:res=episode(engine,row,task)
                except Exception as e:
                    with (args.run/'interruptions.jsonl').open('a') as status:
                        print(json.dumps(dict(index=row['index'],error=type(e).__name__)),file=status)
                    raise
                out.write(json.dumps(res,separators=(',',':'))+'\n')
                out.flush()
                # Space out requests on a shared laptop. Outside each episode timer.
                time.sleep(.22)
                if (row['index']+1)%40==0:
                    os.fsync(out.fileno())
                    print('progress',row['index']+1,'of',len(plan),flush=True)
    finally:
        if engine:engine.unload()

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--freeze',action='store_true')
    for name in ('host','menu','run'):parser.add_argument('--'+name,type=Path)
    main(parser.parse_args())
