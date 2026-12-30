"""Lock the balanced held-out schedule and verify that the test inputs did not drift."""
from collections import Counter,defaultdict
from pathlib import Path
import itertools,random,sys,argparse
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
from acquire import read,put,hfile,check,sha,encode
from inventory import rank
import materials,statistics_core as stats
SEED=202612308
ORDER=HERE/'order.json'

def allocation(rows):
    # One project per owner. Keep a project in one panel, and rotate the five
    # treatments across all five period slots within every client/seed/hint.
    groups=defaultdict(list)
    for r in rows:groups[r['category']].append(r['key'])
    check({k:len(v) for k,v in groups.items()}==dict(repeat=24,migration=21,transfer=19),'counts')
    panels=[[] for i in range(5)]
    i=0
    for group in ('migration','transfer','repeat'):
        for key in sorted(groups[group],key=lambda x:rank('cold',x)):
            panels[i%5].append(key)
            i+=1
    rng=random.Random(SEED)
    rng.shuffle(panels)
    schedule=[]
    strata=list(itertools.product(stats.CLIENTS,stats.SEEDS,stats.HINTS))
    for si,(client,seed,hint) in enumerate(strata):
        layout=list(stats.ARMS);rng.shuffle(layout)
        for pi,panel in enumerate(panels):
            ids=sorted(panel,key=lambda k:rank('stage',client,seed,k))
            rotation=(pi+si)%5
            for t in range(5):
                schedule.append(dict(client=client,seed=seed,hint=hint,arm=layout[(rotation+t)%5],
                    ids=ids,panel=pi+1,period=t+1))
    # Keep the primary run complete before looking at the extra hint condition.
    chunks=[schedule[i:i+5] for i in range(0,len(schedule),5)]
    plan=[]
    for hint in stats.HINTS:
        blocks=[b for b in chunks if b[0]['hint']==hint]
        rng.shuffle(blocks)
        for block in blocks:
            for r in block:plan.append(dict(pair=len(plan)+1,**r))
    return plan

def validate(plan):
    check(len(plan)==200 and len({v['pair'] for v in plan})==200,'pairs')
    check(all(len(set(b['ids']))==len(b['ids']) and len(b['ids']) in (12,13) for b in plan),'panel')
    cells=Counter()
    for b in plan:
        for key in b['ids']:cells[key,b['client'],b['seed'],b['hint'],b['arm']]+=1
    check(len(cells)==2560 and set(cells.values())=={1},'factorial')
    for client,seed,hint in itertools.product(stats.CLIENTS,stats.SEEDS,stats.HINTS):
        blocks=[b for b in plan if (b['client'],b['seed'],b['hint'])==(client,seed,hint)]
        check(len(blocks)==25,'block')
        check(len({(b['period'],b['arm']) for b in blocks})==25,'period')
        check(len({(b['panel'],tuple(b['ids'])) for b in blocks})==5,'varying_order')
    return True

def preflight(root):
    roster=materials.catalog()
    index=read(HERE/'material-index.json')
    check(hfile(root/'index.json')==hfile(HERE/'material-index.json'),'material_index')
    commits=read(HERE/'commit-bytes.json')
    check(len(commits)==128,'commit_count')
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
    order=allocation(preflight(a.materials))
    validate(order)
    if a.freeze:put(ORDER,order)
    check(read(ORDER)==order,'allocation_drift')
    print('verified 64 owners, 128 commit sources and notices, 200 desktop pairs, 2560 assignments')
    print('order',hfile(ORDER))
