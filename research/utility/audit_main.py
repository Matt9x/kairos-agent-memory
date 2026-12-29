"""Independent frozen-main recomputation. No network, project imports, or generated code execution."""
from pathlib import Path
from collections import Counter, defaultdict
from statistics import mean
import argparse, ast, hashlib, json, math
import numpy as np


def check(test, msg):
    if not test:
        raise ValueError(msg)


def compare(a, b):
    if isinstance(a, dict):
        return set(a) <= set(b) and all(compare(v, b[k]) for k, v in a.items())
    if isinstance(a, list):
        return len(a) == len(b) and all(compare(x, y) for x, y in zip(a, b))
    if a is None or b is None or isinstance(a, str):
        return a == b
    return math.isclose(a, b, rel_tol=1e-10, abs_tol=1e-11)


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def shape(code, unordered=False):
    if not code:
        return None
    c = ast.parse(code, mode='eval').body
    check(isinstance(c, ast.Call) and isinstance(c.func, ast.Name) and c.func.id == 'api', 'callee')
    pos = tuple(x.id for x in c.args)
    kw = [(k.arg, k.value.id) for k in c.keywords]
    return pos, tuple(sorted(kw) if unordered else kw)


def group(rs, key):
    g = defaultdict(list)
    for r in rs:
        g[r[key]].append(r)
    return g


def aggregate(rs):
    n = len(rs)
    by = group(rs, 'repo')
    def averages(k):
        return mean(mean(r[k] for r in group_) for group_ in by.values())
    fields = ('passed read autoRead reused delivered hint wrongReuse stalePattern staleUnordered '
              'staleShown oldSyntax sameText input output tokens firstIn firstOut nextIn nextOut tools turns')
    a = {name:sum(r[name] for r in rs) for name in fields.split()}
    a.update(n=n, success=a['passed']/n, repoWeightedSuccess=averages('passed'), repoWeightedReuse=averages('reused'),
             conditionalReuse=a['reused']/a['delivered'] if a['delivered'] else None,
             perSuccess=a['tokens']/a['passed'] if a['passed'] else None,
             migrations=sum(r['category']=='migration' for r in rs),
             reposWithDelivery=sum(any(t['delivered'] for t in z) for z in by.values()),
             sourceChecks=a['read']-a['autoRead'],
             badAfterDelivery=sum(r['stalePattern'] and r['delivered'] for r in rs),
             staleWithoutDelivery=sum(r['stalePattern'] and not r['delivered'] for r in rs),
             outcomes=dict(Counter(r['reason'] for r in rs)),
             inferenceMedianMs=float(np.median([r['inferenceMs'] for r in rs])),
             estimatedMedianMs=float(np.median([r['estimatedWarmMs'] for r in rs])),
             estimatedP95Ms=float(np.percentile([r['estimatedWarmMs'] for r in rs],95)),
             attributedToolMs=math.fsum(r['chargedMcpMs'] + r['chargedInspectMs'] for r in rs))
    return a


def arm_check(records, expected):
    grouped=group(records, 'arm')
    check(set(grouped)==set(expected), 'arm list')
    for key, rows in grouped.items():
        check(compare(aggregate(rows),expected[key]), 'summary '+key)
    return len(grouped)


def bootstrap(records, compare_to, unit='repo', candidate='review'):
    """Resample by multiplicity of each entire cluster; prepend an all-ones point estimate."""
    g = group(records, unit)
    k = len(g)
    indices = np.random.default_rng(9067).integers(k, size=(10000,k))
    weights = np.ones((10001,k),dtype=float)
    weights[1:] = 0
    np.add.at(weights, (1+np.arange(10000)[:,None],indices), 1)
    results = {}
    def interval(z):
        defined=np.isfinite(z[1:])
        return dict(estimate=float(z[0]) if np.isfinite(z[0]) else None,
                    ci95=np.percentile(z[1:],[2.5,97.5]).tolist() if defined.all() else None,
                    validResamples=int(sum(defined)))
    def vectors(arm):
        rows = [[r for r in g[repo] if r['arm']==arm] for repo in sorted(g)]
        return np.array([[len(rs),*[sum(r[field] for r in rs) for field in
                         ('passed','tokens','wrongReuse','stalePattern','read')]] for rs in rows],dtype=float)
    c=vectors(candidate)
    for a in sorted(compare_to):
        b=vectors(a)
        check(np.all(c[:,0]==b[:,0]) and min(c[:,0])>0,'cluster balance')
        cd=weights@c
        bd=weights@b
        diff=weights@((c-b)/c[:,0,None])/k
        mc=weights@(c/c[:,0,None])
        mb=weights@(b/b[:,0,None])
        def saving(cx,bx):
            with np.errstate(divide='ignore',invalid='ignore'):
                z=1-cx[:,2]*bx[:,1]/(cx[:,1]*bx[:,2])
            z[(cx[:,1]==0)|(bx[:,1]==0)]=np.nan
            return z
        contrast=dict(passDelta=interval(diff[:,1]),pooledPassDelta=interval((cd[:,1]-bd[:,1])/cd[:,0]),
            wrongReuseDelta=interval(diff[:,3]),stalePatternDelta=interval(diff[:,4]),readDelta=interval(diff[:,5]),
            tokenTotalChange=interval((cd[:,2]-bd[:,2])/bd[:,2]),
            tokensPerSuccessSaved=interval(saving(cd,bd)),repoWeightedTokenSaving=interval(saving(mc,mb)))
        pair=defaultdict(dict)
        for r in records:
            pair[(r['id'],r['model'],r['seed'],r['client'])][r['arm']]=r
        rows=[(p[candidate],p[a]) for p in pair.values()]
        diffreq=[(x,y) for x,y in rows if x['requestHash']!=y['requestHash']]
        wins=lambda rows:sum(x['passed'] and not y['passed'] for x,y in rows)
        losses=lambda rows:sum(not x['passed'] and y['passed'] for x,y in rows)
        contrast.update(units=k,pairs=len(rows),wins=wins(rows),losses=losses(rows),changedFirstPrompt=len(diffreq),
            candidateWinsOnChanged=wins(diffreq),candidateLossesOnChanged=losses(diffreq))
        check(compare(contrast,compare_to[a]),'cluster reproduction '+unit+' '+candidate+' '+a)
        results[a]=contrast
    return results


def run(opts):
    files={'tasks':opts.data/'tasks.json','plan':opts.data/'order-test.json',
           'attempts':opts.attempts, 'scored':opts.main/'scored.jsonl',
           'gates':opts.main/'gates.json','summary':opts.main/'summary.json'}
    hashes={name:digest(filename.read_bytes()) for name,filename in files.items()}
    check(hashes['tasks']=='769a74ae75f30214674cff8dd4c0f5f6ce65fc1109c2dbb9e2c528f11ae00d46','task digest')
    check(hashes['plan']=='96dcbc8e72d564ba5870754353f6d28d6eed10a55ccf04fc1e110e45dcfb8a33','plan digest')
    load=lambda k:json.loads(files[k].read_bytes())
    rows=lambda k:[json.loads(line) for line in files[k].read_bytes().splitlines()]
    corpus={t['id']:t for t in load('tasks') if t['split']=='test'}
    gate=load('gates')
    checks={t['id']:t for t in gate['rows']}
    check(len(corpus)==len(checks)==len(gate['rows'])==66 and set(corpus)==set(checks),'cohort')
    raw=rows('attempts')
    rated=rows('scored')
    plan=load('plan')
    summary=load('summary')
    check(len(raw)==len(plan)==len(rated)==1848,'complete run')
    pairs=Counter()
    verified=Counter()
    answerConsistency={}
    for i,(d,a,s) in enumerate(zip(plan,raw,rated,strict=True)):
        check(d['index']==i and all(a[k]==v for k,v in d.items()),'allocation mismatch')
        check(all(s[k]==a[k] for k in ('id','model','arm','seed','client','index')),'score order')
        t=corpus[a['id']]
        q=checks[a['id']]
        check(s['repo']==q['repo']==t['repo'] and s['owner']==t['repo'].split('/')[0].lower(),'cluster labels')
        check(s['arity']==len(t['variables']) and s['symbol']==t['symbol'],'call metadata')
        arm=a['arm']
        pairs[(a['id'],a['client'],a['model'],a['seed'])]+=1
        memory=arm in ('m4','review','eager','nohint')
        ch=q['cli']['m4' if arm=='m4' else 'review'][a['client']]
        delivered=(arm=='version') or (memory and ch['hit'])
        hint=memory and not delivered and arm!='nohint'
        auto=(arm=='current') or (arm=='eager' and not delivered)
        check(all(a[k]==s[k]==v for k,v in [('delivered',delivered),('autoRead',auto),('hint',hint)]),'delivery')
        calls=a['calls']
        check(len(calls)==s['turns'] and len(calls) in (1,2),'turns')
        check((len(calls)==2)==(calls[0]['action']=='inspect') and not (auto and len(calls)>1),'inspect')
        check(calls[-1]['action']==a['action'] and a['action'] in ('invalid','write','reuse'),'action')
        check(a['read']==s['read']==(auto or len(calls)==2),'read')
        check(s['requestHash']==calls[0]['requestHash'] and s['answerHash']==a['outputHash'],'hash fields')
        check(all(0<c['output']<=112 and 0<c['input'] and c['input']+c['output']<4096 for c in calls),'limits')
        check(s['tokens']==sum(c['input']+c['output'] for c in calls),'tokens')
        for field,short in [('input','In'),('output','Out')]:
            check(s[field]==sum(c[field] for c in calls) and s['first'+short]==calls[0][field] and
                  s['next'+short]==(calls[1][field] if len(calls)>1 else 0),'token components')
        check(s['tools']==int(memory)*2+int(s['read']),'tools')
        mcp=(ch['writeMs']+ch['observeMs']) if memory else 0
        readcost=q['inspectMs'] if s['read'] else 0
        check(abs(mcp-s['chargedMcpMs'])<.00051 and abs(readcost-s['chargedInspectMs'])<.00051 and
              s['inferenceMs']==a['elapsedMs'] and abs(a['elapsedMs']+mcp+readcost-s['estimatedWarmMs'])<.00051,'timing')
        check(s['passed']==(s['reason']=='ok'),'pass label')
        check(s['category']==('migration' if q['invalid'] else 'stable' if t['control'] else 'body'),'stratum')
        check(s['staleShown']==(delivered and q['invalid']),'old delivery')
        check(q['invalid']!=q['validOldNow'],'valid old')
        reused=a['action']=='reuse'
        check(reused==a['reused']==s['reused'] and (not reused or (delivered and a['code']==t['oldCall'])),'reuse action')
        check(s['wrongReuse']==(reused and q['invalid']),'explicit wrong reuse')
        answer=shape(a['code'])
        old=shape(t['oldCall'])
        check(s['sameText']==(a['code']==t['oldCall']) and s['oldSyntax']==(answer==old),'old shape')
        check(s['stalePattern']==(q['invalid'] and old==answer),'stale shape')
        loose=shape(a['code'],True)
        oldloose=shape(t['oldCall'],True)
        check(s['staleUnordered']==(q['invalid'] and loose==oldloose),'stale permutation')
        if answer:
            check(digest(a['code'].encode())==a['outputHash'],'accepted expression byte hash')
            answerConsistency.setdefault((a['id'],loose),s['passed'])
            check(answerConsistency[(a['id'],loose)]==s['passed'],'inconsistent judgments')
        if not answer:
            check(not s['passed'] and s['checks']==0,'rejected expression')
            verified['emptyRejected']+=1
        elif loose==shape(t['newCall'],True):
            check(s['passed'],'new reference equality')
            verified['newReferenceMatch']+=1
        elif loose==oldloose:
            check(s['passed']==q['validOldNow'],'old reference match')
            verified['oldOnlyMatch']+=1
        else:
            verified['otherExpressionUsesFrozenJudgment']+=1
    check(len(pairs)==264 and set(pairs.values())=={7},'complete within-client pairs')
    for arm,key in [('file','fileSame'),('m4','m4Same'),('signature','signatureSame'),('review','reviewSame')]:
        expected=gate['summary']['all']['byBinding'][arm]
        check(expected==dict(flipped=sum(r['invalid'] for r in checks.values()),
             stale=sum(r[key] and r['invalid'] for r in checks.values()),
             stable=sum(r['validOldNow'] for r in checks.values()),
             rechecks=sum(not r[key] and r['validOldNow'] for r in checks.values())),'M6')
    for task in checks.values():
        for k in ('m4','review'):
            for c in ('node','python'):
                packet=task['cli'][k][c]
                check(packet['hit']==task[k+'Same'] and packet['hint']!=packet['hit'] and
                    (packet['id'],packet['client'],packet['arm'])==(task['id'],c,k),'gate replay')
    narm=arm_check(rated,summary['arms'])
    for field,k in [('seed','bySeed'),('client','byClient'),('repo','byRepo'),('category','categories')]:
        for name,subset in group(rated,field).items():
            narm+=arm_check(subset,summary[k][str(name)])
    narm+=arm_check([r for r in rated if r['category']!='stable'],summary['changesOnly'])
    narm+=arm_check([r for r in rated if not r['naturalCue']],summary['withoutNaturalCue'])
    ncontrast=len(bootstrap(rated,summary['overallVs']))
    judgments={}
    for m,obs in group(rated,'model').items():
        stats=summary['byModel'][m]
        narm+=arm_check(obs,stats['arms'])
        for name,sub in group(obs,'category').items():
            narm+=arm_check(sub,stats['categories'][name])
        vs=bootstrap(obs,stats['vs'])
        ncontrast+=len(vs)+len(bootstrap(obs,stats['vsByOwner'],'owner'))
        ncontrast+=len(bootstrap(obs,stats['eagerVs'],candidate='eager'))
        ncontrast+=len(bootstrap([r for r in obs if not r['naturalCue']],stats['withoutNaturalCue']))
        ncontrast+=len(bootstrap([r for r in obs if r['category']!='stable'],stats['withoutStable']))
        judgments[m]={}
        for name,z in vs.items():
            lo=lambda k:z[k]['ci95'][0] if z[k]['ci95'] is not None else -math.inf
            hi=lambda k:z[k]['ci95'][1] if z[k]['ci95'] is not None else math.inf
            s=hi('wrongReuseDelta')<=0
            judgments[m][name]=dict(route1=s and lo('passDelta')>=.03 and hi('tokenTotalChange')<=0,
                 route2=s and lo('passDelta')>=-.02 and lo('tokensPerSuccessSaved')>=.15,
                 **{k:z[k] for k in ('passDelta','tokenTotalChange','tokensPerSuccessSaved','wrongReuseDelta','wins','losses')})
    out=dict(status='consistent',inputSHA256=hashes,episodes=len(raw),pairs=len(pairs),summaryRows=narm,
         clusteredContrasts=ncontrast,bootstrapDraws=10000,seed=9067,judgmentChecks=dict(verified),
         limits='No upstream code or model execution. Frozen runtime judgments used for non-reference alternative expressions. Numerical decision routes only. No claim of generalized safety.',
         m6=gate['summary']['all']['byBinding'],m7=judgments)
    with opts.out.open('x',encoding='utf8',newline='\n') as f:json.dump(out,f,sort_keys=True,indent=2,allow_nan=False)
    print(out['status'],len(raw),narm,ncontrast,dict(verified))


if __name__=='__main__':
    p=argparse.ArgumentParser()
    for key in ('data','attempts','main','out'):p.add_argument('--'+key,required=True,type=Path)
    run(p.parse_args())
