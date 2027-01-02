"""Seeded, arm-balanced schedules. Labels and oracle are intentionally not imported."""
from pathlib import Path
import json, random, hashlib, argparse, sys, math
from local_model import MODELS

HERE=Path(__file__).resolve().parent
ARMS=('none','version','m4','review','current','nohint','eager')
DEV_SEED=290201
BLOCKS=[(0,291201),(1,291201),(1,291202),(0,291202)]
REPAIR_ARMS=('none','version','m4','review')

def schedule(tasks,split):
    selected=[t for t in tasks if t['split']==split]
    ids=sorted(t['id'] for t in selected)
    client_order=ids[:]
    random.Random(64271).shuffle(client_order)
    full=[]
    blocks=BLOCKS if split=='test' else [(0,DEV_SEED),(1,DEV_SEED)]
    for block,(model,seed) in enumerate(blocks):
        rng=random.Random(314159+block+(10 if split=='test' else 0))
        tasks_order=ids[:]
        rng.shuffle(tasks_order)
        for j,key in enumerate(tasks_order):
            if j%7==0:
                base=list(ARMS)
                shift=list(range(7))
                rng.shuffle(base)
                rng.shuffle(shift)
            i=shift[j%7]
            client=['node','python'][(client_order.index(key)+model+int(seed==291202))%2]
            for position,arm in enumerate(base[i:]+base[:i]):
                full.append(dict(id=key,model=MODELS[model],client=client,seed=seed,block=block,
                                 position=position,arm=arm,index=len(full)))
    for b,_ in enumerate(blocks):
        group=[r for r in full if r['block']==b]
        assert len({(r['id'],r['arm']) for r in group})==len(ids)*len(ARMS)
        for arm in ARMS:
            counts=[sum(1 for r in group if r['arm']==arm and r['position']==s) for s in range(7)]
            assert max(counts)-min(counts)<=1
    if split=='test':
        for key in ids:
            for model in MODELS:
                assert {r['client'] for r in full if r['id']==key and r['model']==model}=={'node','python'}
    return full

def repair_order(tasks):
    # Four independent workers in every wave; workers never see another assignment.
    out=[]
    rng=random.Random(91807)
    a=list(REPAIR_ARMS)
    rng.shuffle(a)
    ids=sorted(t['id'] for t in tasks)
    rng.shuffle(ids)
    for i in range(4):
        group=[dict(id=k,arm=a[(j+i)%4]) for j,k in enumerate(ids)]
        rng.shuffle(group)
        for row in group:
            row.update(slot='s%02d'%(1+len(out)),wave=i+1)
            out.append(row)
    assert len({(r['id'],r['arm']) for r in out})==16
    return out

if __name__=='__main__':
    tasks=json.loads((HERE/'data/tasks.json').read_bytes())
    for split in ['development','test','repairs']:
        rows=repair_order(json.loads((HERE/'repairs/tasks.json').read_bytes())) if split=='repairs' else schedule(tasks,split)
        dest=HERE/('data/order-'+split+'.json')
        encoded=(json.dumps(rows,separators=(',',':'))+'\n').encode()
        if dest.exists():assert dest.read_bytes()==encoded
        else:dest.write_bytes(encoded)
        print(split,len(rows),hashlib.sha256(encoded).hexdigest())
