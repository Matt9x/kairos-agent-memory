"""Planning estimates from disjoint, older projects only. No evaluation row is accepted."""
import argparse, math, statistics as st
from pathlib import Path
import sys
sys.path.insert(0,str(Path(__file__).resolve().parent))
from acquire import read,check,put,hfile
import statistics_core as stats
def planning(rows):
    ids={r['id'] for r in rows}
    check(len(ids)==8 and len(rows)==96 and {r['seed'] for r in rows}=={81041},'development_inputs_only')
    held={q['id'] for q in read(Path(__file__).with_name('roster.json'))['selected']}
    check(not ids.intersection(held),'holdout_overlap')
    table={(r['id'],r['client'],r['arm'],r['hint']):r for r in rows}
    check(len(table)==len(rows),'duplicates')
    results=[]
    arms=[]
    for client in stats.CLIENTS:
        for arm in stats.ARMS:
            subset=[r for r in rows if r['client']==client and r['arm']==arm and not r['hint']]
            check(len(subset)==8,'pilot_cell')
            arms.append(dict(client=client,arm=arm,n=len(subset),
                passed=sum(r['passed'] for r in subset),applied=sum(r['applied'] for r in subset),
                tokens=sum(r['tokens'] for r in subset),clientOk=sum(r['clientOk'] for r in subset)))
        for base in ('none','m4','current'):
            a,b=[[table[k,client,arm,False] for k in sorted(ids)] for arm in ('candidate',base)]
            diff=[int(l['passed'])-int(r['passed']) for l,r in zip(a,b)]
            sd=st.stdev(diff)
            factor=st.NormalDist().inv_cdf(.975)+st.NormalDist().inv_cdf(.8)
            # Small-pilot planning only. Zero observed variance is not perfect power.
            results.append(dict(client=client,reference=base,n=8,sd=sd,diff=st.fmean(diff),
                detect3ppAt80=math.ceil((factor*sd/.03)**2) if sd else None,
                halfWidth64=st.NormalDist().inv_cdf(.975)*sd/8 if sd else None,
                mde64=factor*sd/8 if sd else None))
    avg=st.mean(r['elapsedMs'] for r in rows)
    return dict(developmentRows=len(rows),ids=sorted(ids),seed=81041,arms=arms,planning=results,
                averageMs=avg,expectedHours=avg*2560/3600000,ownerCap=64,
                rechecks=sum(r['coldAttempts']-1 for r in rows),
                setupFailures=sum(not r['clientOk'] for r in rows),
                interpretation='Descriptive pilot SD, two-sided normal approximation at .05 and .8. Treat each owner as one unit. New sample cannot be assumed to resolve effects near 3 pp.')
if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('input',type=Path);p.add_argument('out',type=Path)
    args=p.parse_args()
    result=planning(stats.read_jsonl(args.input))
    result['developmentDigest']=hfile(args.input)
    put(args.out,result)
    print('planning',len(result['planning']),'hours',round(result['expectedHours'],2))
