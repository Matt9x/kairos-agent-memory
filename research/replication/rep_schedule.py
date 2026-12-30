"""Deterministic six-period allocation. No score or host module is imported."""
from collections import Counter,defaultdict
from pathlib import Path
import itertools,random,sys,argparse
HERE=Path(__file__).resolve().parent
sys.path[:0]=[str(HERE),str(HERE.parent/'independent')]
from acquire import read,put,hfile,check,sha,encode
SEED=202612311
ORDER=HERE/'order.json'
CLIENTS=('codex','opencode')
ARMS=('none','date','m4','current','candidate','guarded')
SEEDS=(92001,92002)
HINTS=(False,True)
def rank(*fields):return sha(('|'.join(['replication-1',*map(str,fields)])).encode())

def allocation(rows):
    groups=defaultdict(list)
    for r in rows:groups[r['category']].append(r['key'])
    check(6<=len(rows)<=32 and set(groups)<=set(('repeat','migration','transfer')),'counts')
    panels=[[] for _ in ARMS]
    for i,key in enumerate(k for c in ('migration','transfer','repeat') for k in sorted(groups[c],key=lambda x:rank('cold',x))):
        panels[i%6].append(key)
    rng=random.Random(SEED)
    rng.shuffle(panels)
    plan=[]
    for hint in HINTS:
        chunks=[]
        for client,seed in itertools.product(CLIENTS,SEEDS):
            layout=list(ARMS)
            rng.shuffle(layout)
            for pi,panel in enumerate(panels):
                ids=sorted(panel,key=lambda k:rank('stage',client,seed,k))
                chunks.append([dict(client=client,seed=seed,hint=hint,arm=layout[(pi+t)%6],
                    ids=ids,panel=pi+1,period=t+1) for t in range(6)])
        rng.shuffle(chunks)
        for block in chunks:
            for r in block:plan.append(dict(pair=len(plan)+1,**r))
    return plan

def validate(plan,index):
    ids={r['key'] for r in index}
    n=len(ids)
    check(6<=n<=32 and n==len(index) and plan==allocation(index),'plan_assignment')
    check(len(plan)==288 and [b['pair'] for b in plan]==list(range(1,289)),'pairs')
    check(all(len(set(b['ids']))==len(b['ids']) and n//6<=len(b['ids'])<=(n+5)//6 for b in plan),'panel')
    expected=set(itertools.product(ids,CLIENTS,SEEDS,HINTS,ARMS))
    cells=Counter((key,b['client'],b['seed'],b['hint'],b['arm']) for b in plan for key in b['ids'])
    check(set(cells)==expected and set(cells.values())=={1},'factorial')
    for cli,seed,hint in itertools.product(CLIENTS,SEEDS,HINTS):
        blocks=[b for b in plan if (b['client'],b['seed'],b['hint'])==(cli,seed,hint)]
        check(len(blocks)==36 and len({(b['period'],b['arm']) for b in blocks})==36,'period')
        check(len({(b['panel'],tuple(b['ids'])) for b in blocks})==6,'varying_order')
    return True

def preflight(root):
    import materials
    roster=materials.catalog()
    index=read(HERE/'material-index.json')
    check(hfile(root/'index.json')==hfile(HERE/'material-index.json'),'material_index')
    commits=read(HERE/'commit-bytes.json')
    check(len(index)==len(roster) and len(commits)==2*len(index),'commit_count')
    pairs={(c['id'],c['era']):c for c in commits}
    for rec in index:
        key=rec['key']
        info=roster[key]
        d=materials.make(info)
        for stage,body,meta,code,raw,era in [('s1','first','host','prior','old','old'),('s2','last','brief','brief','current','new')]:
            src=root/key/stage/'policy.py'
            check(not src.is_symlink() and hfile(src)==rec[raw]==info[era+'Sha'],'source_hash')
            pinned=pairs[key,era];project=materials.P[info['parent']][era]
            check(pinned['commit']==project['commit'] and pinned['source']==rec[raw] and
                  pinned['notice']==project['licenseSha256'],'immutable_release')
            check(hfile(root/key/stage/'adapter.py')==rec[body]==sha(d[body]),'consumer_hash')
            check(hfile(root/key/(stage+'.json'))==rec[code]==sha(encode(d[meta])),'task_hash')
    return index

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('materials',type=Path)
    p.add_argument('--freeze',action='store_true')
    a=p.parse_args()
    index=preflight(a.materials)
    order=allocation(index)
    validate(order,index)
    if a.freeze:put(ORDER,order)
    check(read(ORDER)==order,'allocation_drift')
    print('verified',len(index),'owners',len(order),'restart pairs',len(index)*48,'assignments')
    print('order',hfile(ORDER))
