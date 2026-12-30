"""Reconcile de-identified behavior results with saved file hashes, without loading any library."""
import argparse, collections, itertools, sys
from pathlib import Path
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent))
from acquire import read,put,check,hfile
from statistics_core import ARMS,CLIENTS,HINTS,SEEDS,read_jsonl,validate

def paired_interval(diffs):
    """Exact distribution of the paired empirical bootstrap for a binary outcome.

    Both seeds stay with their owner. There are up to 17**17 ordered resamples but
    only 69 possible net totals. Retain integer weights through the quantile step.
    """
    n=len(diffs)
    check(n and all(type(d) is int and -2<=d<=2 for d in diffs),'invalid_deltas')
    counts=collections.Counter(diffs)
    masses={0:1}
    for _ in range(n):
        nxt=collections.Counter()
        for k,v in masses.items():
            for d,weight in counts.items():nxt[k+d]+=v*weight
        masses=nxt
    draws=n**n
    check(sum(masses.values())==draws,'bootstrap_loss')
    def quantile(parts):
        cumulative=0
        for k,weight in sorted(masses.items()):
            cumulative+=weight
            if 40*cumulative>=draws*parts:return 100*k/(2*n)
    return dict(owners=n,attempts=2*n,pointPp=100*sum(diffs)/(2*n),
        interval95Pp=[quantile(1),quantile(39)],orderedResamples=str(draws),
        improvedOwners=sum(v>0 for v in diffs),worseOwners=sum(v<0 for v in diffs),
        tiedOwners=diffs.count(0))

def describe(items):
    return dict(n=len(items),applied=sum(t['applied'] for t in items),passed=sum(t['accepted'] for t in items),
                static=sum(t['static'] for t in items),
                staticOnly=sum(t['static'] and not t['accepted'] for t in items),
                behaviorOnly=sum(t['accepted'] and not t['static'] for t in items),
                calls=sum(t['calls'] for t in items),reasons=collections.Counter(t['reason'] for t in items))

def compare(rows,results,pins,controls):
    ix={(r['pair'],r['id']):r for r in validate(rows)}
    projects={r['id']:r for r in pins['rows']}
    checks={r['id']:r for r in controls}
    check(len(controls)==len(projects)==len(pins['rows'])==18 and checks.keys()==projects.keys(),'controls')
    for k,r in checks.items():
        check(r['parent']==projects[k]['parent'] and r['positive']['accepted']
              and r['positive']['calls']>=3,'control_error')
    grouped=collections.defaultdict(dict)
    seen=set()
    for v in results:
        index=v['pair'],v['id']
        check(index in ix and index not in seen,'unmatched_pair')
        seen.add(index)
        r=ix[index];p=projects[v['id']]
        check(all(v[k]==r[k] for k in ('fileDigest','applied','category','arm','seed','hint','client'))
              and v['static'] is r['passed'] and v['partial'] is (p['status']=='partial'),'joined')
        check(v['accepted'] is (v['reason']=='ok') and (not v['accepted'] or v['calls']>=3)
              and v['applied'] is (v['reason']!='unfilled') and type(v['calls']) is int and v['calls']>=0,'result')
        cell=(r['client'],r['hint'],r['arm'])
        grouped[cell][(r['id'],r['seed'])]=v
    check(len(seen)==720 and len(grouped)==len(CLIENTS)*len(HINTS)*len(ARMS),'incomplete_design')
    cells={(key,s) for key in projects for s in SEEDS}
    check(all(set(group)==cells for group in grouped.values()),'incomplete_project')
    groups={'scored':[], 'byte-identical':[], 'normalized-LF':[], 'compatibility':[], 'partial':[]}
    for pid,pin in projects.items():
        if pin['status']=='scored':
            groups['scored'].append(pid)
            groups[pin['match']].append(pid)
        else:groups['partial'].append(pid)
    check([len(x) for x in groups.values()]==[17,6,1,10,1],'pin_coverage')
    totals=[]
    for cli,hint,arm in itertools.product((*CLIENTS,'all'),HINTS,ARMS):
        pop=[x for x in results if not x['partial'] and x['arm']==arm and x['hint']==hint
             and cli in (x['client'],'all')]
        detail=describe(pop)
        totals.append(dict(client=cli,arm=arm,hint=hint,n=len(pop),passed=detail['passed'],
            applied=detail['applied'],disagree=detail['staticOnly']+detail['behaviorOnly'],reasons=detail['reasons']))
    panels=[];per_project=[]
    for (cli,hint,arm),cell in sorted(grouped.items()):
        records={k:[cell[k,s] for s in SEEDS] for k in projects}
        for k,p in projects.items():
            per_project.append(dict(client=cli,hint=hint,arm=arm,id=k,distribution=p['distribution'],
                status=p['status'],match=p['match'],**describe(records[k])))
        for label,keys in groups.items():
            panel=dict(client=cli,hint=hint,arm=arm,population=label,
                **describe([v for k in keys for v in records[k]]))
            if arm!='candidate' and len(keys)>1:
                candidate=grouped[cli,hint,'candidate']
                deltas=[sum(int(candidate[k,s]['accepted'])-int(cell[k,s]['accepted']) for s in SEEDS) for k in keys]
                panel['candidateMinusThisArm']=paired_interval(deltas)
            panels.append(panel)
    return dict(scored=680,partial=40,descriptions=totals),dict(
        scope='secondary paired library checks on the same saved actions, no release decision',
        unit='one owner with two seeds, exact empirical bootstrap percentile interval, no multiplicity adjustment',
        panels=panels,perProject=per_project)

def main():
    p=argparse.ArgumentParser()
    for key in ['trial','behavior','output']:p.add_argument(key,type=Path)
    args=p.parse_args()
    pins=read(HERE/'versions.json')
    check(all(hfile(HERE/k)==d for k,d in pins['probes'].items()),'probe_drift')
    expected,summary=compare(read_jsonl(args.trial/'rows.jsonl'),read_jsonl(args.behavior/'results.jsonl'),
        pins,read(args.behavior/'controls.json'))
    check(expected==read(args.behavior/'summary.json'),'summary_mismatch')
    put(args.output,summary)
    print('Reconciled 720 paired behaviors, 17 scored projects and one partial control')
if __name__=='__main__':main()
