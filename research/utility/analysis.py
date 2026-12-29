"""Recompute fixed contrasts with whole-repository resampling. No LLM access."""
import argparse, json, os, statistics
from collections import Counter, defaultdict
from pathlib import Path
import numpy as np

B=10000
SEED=9067
def ratio(n,d):
    return n/d if d else None

def parts(rows,*keys):
    out=defaultdict(list)
    for r in rows:
        k=tuple(r[a] for a in keys)
        out[k[0] if len(k)==1 else k].append(r)
    return dict(out)

def summarize(rows):
    count=len(rows)
    keys=('passed','read','autoRead','reused','delivered','hint','wrongReuse','stalePattern','staleUnordered',
          'staleShown','oldSyntax','sameText','input','output','tokens','firstIn','firstOut','nextIn','nextOut','tools','turns')
    z={k:sum(r[k] for r in rows) for k in keys}
    q=lambda key,p:float(np.quantile([r[key] for r in rows],p))
    by_repo=parts(rows,'repo')
    primary=statistics.mean(statistics.mean(row['passed'] for row in group) for group in by_repo.values())
    adoption=statistics.mean(statistics.mean(row['reused'] for row in group) for group in by_repo.values())
    return dict(n=count,**z,success=z['passed']/count,repoWeightedSuccess=primary,perSuccess=ratio(z['tokens'],z['passed']),
        repoWeightedReuse=adoption,conditionalReuse=ratio(z['reused'],z['delivered']),
        reposWithDelivery=sum(any(row['delivered'] for row in group) for group in by_repo.values()),
        sourceChecks=sum(r['read'] and not r['autoRead'] for r in rows),badAfterDelivery=sum(r['stalePattern'] and r['delivered'] for r in rows),
        staleWithoutDelivery=sum(r['stalePattern'] and not r['delivered'] for r in rows),
        migrations=sum(r['category']=='migration' for r in rows),outcomes=dict(Counter(r['reason'] for r in rows)),
        inferenceMedianMs=q('inferenceMs',.5),estimatedMedianMs=q('estimatedWarmMs',.5),estimatedP95Ms=q('estimatedWarmMs',.95),
        attributedToolMs=sum(r['chargedInspectMs']+r['chargedMcpMs'] for r in rows))

def totals(rows):
    return {k:summarize(rs) for k,rs in sorted(parts(rows,'arm').items())}

def draws(count):
    return np.random.default_rng(SEED).integers(0,count,size=(B,count))

def metric(x,estimate):
    finite=np.isfinite(x)
    values=x[finite]
    return {'estimate':float(estimate) if np.isfinite(estimate) else None,
            'ci95':[float(a) for a in np.quantile(values,[.025,.975])] if len(values)==B else None,
            'validResamples':int(finite.sum())}

def contrasts(rows,group='repo',candidate='review'):
    pairs=parts(rows,'id','model','seed')
    byarm={k:{r['arm']:r for r in pair} for k,pair in pairs.items()}
    names=sorted(set(r['arm'] for r in rows))
    assert all(sorted(d)==names and len(d)==len(pairs[k]) for k,d in byarm.items())
    units=sorted(set(r[group] for r in rows))
    matrix=draws(len(units))
    result={}
    if len(units)<2:return {}
    def array(arm):
        bins=parts([r for r in rows if r['arm']==arm],group)
        columns=[]
        for repo in units:
            x=bins[repo]
            columns.append([len(x),sum(t['passed'] for t in x),sum(t['tokens'] for t in x),
                            sum(t['wrongReuse'] for t in x),sum(t['stalePattern'] for t in x),
                            sum(t['read'] for t in x)])
        return np.array(columns,dtype=float)
    c=array(candidate)
    def all_metrics(c,b):
        with np.errstate(invalid='ignore',divide='ignore'):
            ct=c.sum(axis=-2);bt=b.sum(axis=-2)
            cm=c/c[...,0:1];bm=b/b[...,0:1]
            diff=(cm-bm).mean(axis=-2)
            weighted_c=cm.mean(axis=-2);weighted_b=bm.mean(axis=-2)
            savings=1-(ct[...,2]/ct[...,1])/(bt[...,2]/bt[...,1])
            valid=(ct[...,1]>0)&(bt[...,1]>0)
            return {
              'passDelta':diff[...,1],
              'pooledPassDelta':(ct[...,1]-bt[...,1])/ct[...,0],
              'tokensPerSuccessSaved':np.where(valid,savings,np.nan),
              'tokenTotalChange':ct[...,2]/bt[...,2]-1,
              'repoWeightedTokenSaving':np.where(valid,1-(weighted_c[...,2]/weighted_c[...,1])/(weighted_b[...,2]/weighted_b[...,1]),np.nan),
              'wrongReuseDelta':diff[...,3],
              'stalePatternDelta':diff[...,4],
              'readDelta':diff[...,5],
            }
    sampled_c=c[matrix]
    for name in names:
        if name==candidate:continue
        b=array(name)
        assert np.array_equal(c[:,0],b[:,0])
        estimated=all_metrics(c,b)
        sampled=all_metrics(sampled_c,b[matrix])
        records=list(byarm.values())
        different=[q for q in records if q[candidate]['requestHash']!=q[name]['requestHash']]
        detail={k:metric(sampled[k],e) for k,e in estimated.items()}
        result[name]=dict(units=len(units),pairs=len(records),
            wins=sum(int(p[candidate]['passed'] and not p[name]['passed']) for p in records),
            losses=sum(int(p[name]['passed'] and not p[candidate]['passed']) for p in records),
            changedFirstPrompt=len(different),
            candidateWinsOnChanged=sum(p[candidate]['passed'] and not p[name]['passed'] for p in different),
            candidateLossesOnChanged=sum(p[name]['passed'] and not p[candidate]['passed'] for p in different),
            **detail)
    return result


def diagnose(rows):
    group=parts(rows,'id','model','seed','requestHash')
    return dict(episodes=len(rows),distinctFirstRequests=len(group),
        repeatedGroups=sum(len(v)>1 for v in group.values()),
        amongRepeatedDifferentOutcomes=sum(len({(x['action'] if 'action' in x else x['reused'],x['answerHash'],x['passed']) for x in v})>1 for v in group.values()),
        amongRepeatedDifferentInputCounts=sum(len({x['firstIn'] for x in v})>1 for v in group.values()))


def main_report(rows):
    split='test' if len(rows)==1848 else 'development'
    allocation=json.loads((Path(__file__).parent/'data'/('order-'+split+'.json')).read_bytes())
    assert len(rows)==len(allocation)
    for row,item in zip(rows,allocation,strict=True):
        assert all(row[k]==item[k] for k in ('index','id','model','seed','client','arm'))
    assert len({r['index'] for r in rows})==len(rows)
    assert len({(r['id'],r['model'],r['seed'],r['arm']) for r in rows})==len(rows)
    result=dict(arms=totals(rows),byModel={},diagnostics=diagnose(rows),
        categories={cat:totals(rs) for cat,rs in parts(rows,'category').items()},
        byClient={name:totals(rs) for name,rs in parts(rows,'client').items()},
        bySeed={seed:totals(rs) for seed,rs in parts(rows,'seed').items()},
        byRepo={repo:totals(rs) for repo,rs in sorted(parts(rows,'repo').items())},
        withoutNaturalCue=totals([r for r in rows if not r['naturalCue']]),
        changesOnly=totals([r for r in rows if r['category']!='stable']),
        clusters=len({r['repo'] for r in rows}),namespaces=len({r['owner'] for r in rows}),bootstrap={'samples':B,'seed':SEED})
    for model,rs in sorted(parts(rows,'model').items()):
        result['byModel'][model]=dict(arms=totals(rs),categories={cat:totals(x) for cat,x in parts(rs,'category').items()},
           diagnostics=diagnose(rs),vs=contrasts(rs),vsByOwner=contrasts(rs,'owner'),
           eagerVs=contrasts(rs,candidate='eager'),withoutNaturalCue=contrasts([r for r in rs if not r['naturalCue']]),
           withoutStable=contrasts([r for r in rs if r['category']!='stable']))
    result['overallVs']=contrasts(rows)
    return result


def sensitivity(rows):
    plan=json.loads((Path(__file__).parent/'data/order-sensitivity.json').read_bytes())
    for row,item in zip(rows,plan,strict=True):
        assert all(row[k]==item[k] for k in ('index','id','model','seed','client','arm','order'))
    pairs=parts(rows,'model','arm','id')
    effects=[]
    for (model,arm,key),rs in pairs.items():
        assert len(rs)==2 and {r['order'] for r in rs}=={'original','reverse'}
        x,y=sorted(rs,key=lambda r:r['order'])
        for name in ('client','seed','repo','category'):assert x[name]==y[name]
        effects.append(dict(id=key,model=model,repo=x['repo'],category=x['category'],arm=arm,
           arity=x['arity'],naturalCue=x['naturalCue'],delta=int(y['passed'])-int(x['passed']),
           saved=x['tokens']-y['tokens'],samePrompt=x['requestHash']==y['requestHash'],
           sameOutput=(x['answerHash'],x['reused'],x['turns'])==(y['answerHash'],y['reused'],y['turns'])))
    def slice_report(keep):
        selected=[r for r in rows if keep(r)]
        diff=[e for e in effects if keep(e)]
        z={k:totals(x) for k,x in parts(selected,'order').items()}
        z['changes']={name:{'improved':sum(e['delta']>0 for e in es),'worse':sum(e['delta']<0 for e in es),
           'identicalPrompt':sum(e['samePrompt'] for e in es),'identicalOutput':sum(e['sameOutput'] for e in es),
           'pairs':len(es)} for name,es in parts(diff,'arm').items()}
        bins=parts(diff,'repo')
        z['repositories']=len(bins)
        contrasts_by_arm={}
        for name in z['changes']:
            if name=='review':continue
            values=[]
            for repo in sorted(bins):
                unit=parts(bins[repo],'arm')
                values.append(statistics.mean(e['delta'] for e in unit['review'])-statistics.mean(e['delta'] for e in unit[name]))
            values=np.array(values)
            contrasts_by_arm[name]=metric(values[draws(len(values))].mean(axis=1),values.mean())
        z['changeInReviewAdvantage']=contrasts_by_arm
        return z
    return dict(all=slice_report(lambda x: True),multi=slice_report(lambda r:r['arity']>1),
          one=slice_report(lambda r:r['arity']==1),noCueMulti=slice_report(lambda r:r['arity']>1 and not r['naturalCue']),
          byArity={str(k):slice_report(lambda r:r['arity']==k) for k in sorted({r['arity'] for r in rows})},
          byModelMulti={m:slice_report(lambda r:r['arity']>1 and r['model']==m) for m in sorted({r['model'] for r in rows})},
          categories={c:slice_report(lambda r:r['category']==c and r['arity']>1) for c in ('migration','body','stable')})

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('scored',type=Path)
    p.add_argument('output',type=Path)
    p.add_argument('--sensitivity',action='store_true')
    args=p.parse_args()
    rows=[json.loads(line) for line in args.scored.read_bytes().splitlines()]
    report=sensitivity(rows) if args.sensitivity else main_report(rows)
    with args.output.open('x',encoding='utf8',newline='\n') as file:
        json.dump(report,file,ensure_ascii=False,allow_nan=False,sort_keys=True,indent=2)
        file.write('\n')
    print(len(rows),'episodes',len({r['id'] for r in rows}),'tasks',len({r['repo'] for r in rows}),'repositories')
