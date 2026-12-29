"""Set a bounded, independent tool-choice diagnostic without reading model outcomes."""
import json,random
from pathlib import Path
from local_model import MODELS
HERE=Path(__file__).resolve().parent
SEED=291204
ARMS=['none','current','m4','review']
def design():
    rows=json.loads((HERE/'data/tasks.json').read_bytes())
    groups={'migration':[],'body':[],'stable':[]}
    for row in rows:
        if row['split']!='test': continue
        key='stable' if row['control'] else 'migration' if row['oldCall']!=row['newCall'] else 'body'
        groups[key].append(row)
    rng=random.Random(456125)
    for _ in range(100):
        chosen=[]
        for key in ('migration','stable','body'):
            available=[r for r in groups[key] if r['repo'] not in {q['repo'] for q in chosen}]
            if len(available)<8: break
            chosen+=rng.sample(sorted(available,key=lambda r:r['id']),8)
        if len({r['repo'] for r in chosen})==24: break
    assert len(chosen)==24 and len({r['repo'] for r in chosen})==24
    plan=[]
    for model in MODELS:
        ids=[r['id'] for r in chosen]
        rng.shuffle(ids)
        for i,key in enumerate(ids):
            if i%4==0:
                order=ARMS[:]
                offsets=list(range(4))
                rng.shuffle(order)
                rng.shuffle(offsets)
            k=offsets[i%4]
            clients=['node','python']
            if i%2: clients.reverse()
            for client in clients:
                for arm in order[k:]+order[:k]:
                    plan.append(dict(id=key,client=client,model=model,arm=arm,seed=SEED,index=len(plan)))
    assert len(plan)==384
    return plan

if __name__=='__main__':
    dest=HERE/'data/order-live.json'
    encoded=(json.dumps(design(),separators=(',',':'))+'\n').encode()
    if dest.exists():assert dest.read_bytes()==encoded
    else:dest.write_bytes(encoded)
    print('live schedule',len(design()))
