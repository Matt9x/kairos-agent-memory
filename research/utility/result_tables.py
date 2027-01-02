"""Generate human-readable tables. Use only completed, frozen scored files."""
from __future__ import annotations
import argparse,csv,json,statistics
from collections import Counter,defaultdict
from pathlib import Path


def write_table(path,records):
    if not records:raise ValueError('empty table')
    with path.open('x',encoding='utf-8-sig',newline='') as stream:
        writer=csv.DictWriter(stream,fieldnames=list(records[0]))
        writer.writeheader()
        for row in records:
            if any(isinstance(v,str) and v.startswith(('=','+','-','@')) for v in row.values()):
                raise ValueError('unsafe spreadsheet cell')
            writer.writerow(row)

def make(main,out):
    report=json.loads((main/'summary.json').read_bytes())
    rows=[json.loads(s) for s in (main/'scored.jsonl').read_bytes().splitlines()]
    assert len(rows)==1848
    arms=[];comparisons=[];paired=[]
    for name,info in [('all',dict(arms=report['arms'],vs=report['overallVs'])),*report['byModel'].items()]:
        for arm,z in info['arms'].items():
            arms.append({'model':name,'arm':arm,**{k:z[k] for k in ['n','passed','success','repoWeightedSuccess','input','output',
                'firstIn','firstOut','nextIn','nextOut','tokens','perSuccess','read','autoRead','sourceChecks',
                'delivered','hint','reused','wrongReuse','staleShown','stalePattern','staleUnordered','turns',
                'inferenceMedianMs','estimatedMedianMs','estimatedP95Ms']}})
        for other,z in info['vs'].items():
            for k in ['passDelta','pooledPassDelta','tokensPerSuccessSaved','tokenTotalChange','repoWeightedTokenSaving',
                      'wrongReuseDelta','stalePatternDelta','readDelta']:
                low,high=z[k]['ci95'] or (None,None)
                comparisons.append(dict(model=name,reference=other,candidate='review',metric=k,
                   estimate=z[k]['estimate'],low95=low,high95=high,repoCount=z['units'],pairCount=z['pairs'],
                   wins=z['wins'],losses=z['losses'],validDraws=z[k]['validResamples']))
    for reference in ('none','version','m4','current','eager','nohint'):
        pairs=defaultdict(dict)
        for r in rows:
            if r['arm'] in ('review',reference):
                pairs[(r['id'],r['seed'],r['model'])][r['arm']]=r
        for equal in (False,True):
            arm_pairs=[(g['review'],g[reference]) for g in pairs.values()
                       if (g['review']['requestHash']==g[reference]['requestHash'])==equal]
            for idx,name in enumerate(('review',reference)):
                summary=dict(reference=reference,identicalFirstRequest=equal,arm=name,episodes=len(arm_pairs))
                for field in ('passed','tokens','firstIn','firstOut','nextIn','nextOut','turns','reused','read','stalePattern'):
                    summary[field]=sum(v[idx][field] for v in arm_pairs)
                paired.append(summary)
    write_table(out/'arms.csv',arms)
    write_table(out/'paired-intervals.csv',comparisons)
    write_table(out/'prompt-overlap.csv',paired)
    cases=[]
    for (repo,details) in sorted(report['byRepo'].items()):
        for arm,z in details.items():
            cases.append(dict(repo=repo,arm=arm,episodes=z['n'],passed=z['passed'],read=z['read'],reused=z['reused'],
                staleErrors=z['stalePattern'],tokens=z['tokens'],tokensPerSuccess=z['perSuccess']))
    write_table(out/'by-repository.csv',cases)

if __name__=='__main__':
    ap=argparse.ArgumentParser()
    ap.add_argument('main',type=Path)
    ap.add_argument('out',type=Path)
    args=ap.parse_args()
    args.out.mkdir(exist_ok=True,parents=True)
    make(args.main,args.out)
