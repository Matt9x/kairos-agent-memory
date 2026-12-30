"""Offline recomputation of totals and paired intervals, without third-party imports."""
import argparse
import collections
import json
import random
import statistics
from pathlib import Path

ARMS=('no_context','push','mapped','mapped_plus')

def ensure(ok):
    if not ok:raise ValueError('inconsistent_runtime_evidence')

def validate(rows,plan,controls):
    defs={item['id']:item for item in plan['cases']}
    expected={c['id']:c['reference']['groups'] for c in controls}
    ensure(len(defs)==len(expected)==16 and len(plan['pairs'])==16 and len(rows)==256)
    observed={(r['pair'],r['id']):r for r in rows}
    ensure(len(observed)==len(rows)==len({(r['id'],r['model'],r['seed'],r['arm']) for r in rows}))
    slots={}
    for job in plan['pairs']:
        ensure(set(job['ids'])==set(defs) and job['arm'] in ARMS)
        for key in job['ids']:
            row=observed[job['pair'],key];source=defs[key]
            ensure(all(row[f]==job[f] for f in ('model','seed','arm')))
            ensure(all(row[f]==source[f] for f in ('version','distribution','category','repo')))
            ensure(row['tokens']==row['inputTokens']+row['outputTokens'] and row['inputTokens']>0)
            ensure(row['runtimePassed']==(row['runtimeReason']=='ok'))
            ensure(row['applied'] or not (row['passed'] or row['runtimePassed']))
            ensure(not row['runtimePassed'] or row['runtimeCalls']==expected[key])
            ensure(row['category']!='migration' or not row['delivered'])
            if row['category']=='migration' and row['arm'] in ('mapped','mapped_plus'):
                # No example is ever disclosed, and both mapping requests must match.
                slot=(key,row['model'],row['seed'])
                ensure(slots.setdefault(slot,row['requestHash'])==row['requestHash'])
    ensure(len(slots)==32)

def totals(rows):
    cost=sum(r['tokens'] for r in rows)
    n=sum(r['runtimePassed'] for r in rows)
    return dict(n=len(rows),applied=sum(r['applied'] for r in rows),staticPass=sum(r['passed'] for r in rows),
        runtimePass=n,runtimeRate=n/len(rows),tokens=cost,perSuccess=cost/n if n else None,
        deliveryMedianMs=statistics.median(r['deliveryMs'] for r in rows),
        checkedCalls=sum(r['runtimeCalls'] for r in rows),staleEdits=sum(r['staleSyntax'] for r in rows),
        disagreements=sum(r['passed']!=r['runtimePassed'] for r in rows),
        reasons=dict(collections.Counter(r['runtimeReason'] for r in rows)),
        warnings=dict(collections.Counter(w for r in rows for w in r['warnings'])))

def compare(rows,left,right):
    def get(arm):
        return {(r['repo'],r['model'],r['seed']):r for r in rows if r['arm']==arm}
    a=get(left);b=get(right)
    ensure(a.keys()==b.keys())
    score={k:int(a[k]['runtimePassed'])-int(b[k]['runtimePassed']) for k in a}
    by_repo=collections.defaultdict(list)
    for k in sorted(score):by_repo[k[0]].append(score[k])
    values=[statistics.fmean(v) for v in by_repo.values()]
    rng=random.Random(81043)
    samples=sorted(sum(rng.choice(values) for _ in values)/len(values) for _ in range(10000))
    def percentile(q):
        n=(len(samples)-1)*q
        i=int(n)
        return samples[i]+(samples[i+1]-samples[i])*(n-i)
    same=[k for k in a if a[k]['requestHash']==b[k]['requestHash']]
    return dict(candidate=left,reference=right,repositories=len(values),pairs=len(score),
        wins=sum(v==1 for v in score.values()),losses=sum(v==-1 for v in score.values()),ties=sum(v==0 for v in score.values()),
        passDelta=statistics.fmean(values),ci95=[percentile(.025),percentile(.975)],equalRequests=len(same),
        sameRequestDifferentOutcome=sum(score[k]!=0 for k in same))

def block(rows):
    return dict(arms={k:totals([r for r in rows if r['arm']==k]) for k in ARMS},
                push_vs_no_context=compare(rows,'push','no_context'),
                mapped_plus_vs_mapped=compare(rows,'mapped_plus','mapped'))

def summarize(rows):
    return dict(schema='kairos-installed-v1',rows=len(rows),bootstrap=dict(draws=10000,seed=81043,unit='repository'),
        **block(rows),migration=block([r for r in rows if r['category']=='migration']),
        reusable=block([r for r in rows if r['category']!='migration']),
        byModel={k:block([r for r in rows if r['model']==k]) for k in sorted({r['model'] for r in rows})})

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--input',type=Path,required=True)
    parser.add_argument('--order',type=Path,required=True)
    args=parser.parse_args()
    def get(name):return json.loads((args.input/(name+'.json')).read_bytes())
    rows=[json.loads(s) for s in (args.input/'rows.jsonl').read_bytes().splitlines()]
    validate(rows,json.loads(args.order.read_bytes()),get('controls'))
    ensure(summarize(rows)==get('summary'))
    print('matched',len(rows),'behavior receipts and recomputed intervals')
