"""Audit the neutral-choice / automatic-delivery experiment without combining it with the main trial."""
import argparse,json,statistics
from pathlib import Path
import numpy as np
from live_diagnostic import allocation,ARMS,PLAN,instructions,message,menu
from local_model import MODELS,CTX,LIMIT
from run_agent import sha,HERE
from utility_oracle import verify
from prepare import emit,tasks,source
from binding import signature,declared
from analysis import parts,draws,metric

def grade(item,r,cache,gates):
    text=source(item,'new',cache)
    arm=r['arm']
    eligible=json.loads((gates/(r['id']+'.review.'+r['client']+'.json')).read_bytes())['hit']
    current=signature(declared(text,item['symbol']))
    triggered=(arm=='prefetch')
    prior=item['oldCall'] if triggered and eligible else None
    hint=triggered and not eligible
    view=current if arm=='current' or hint else None
    actions=r['calls']
    assert 1<=len(actions)<=3
    for i,c in enumerate(actions):
        allowed=menu(r,triggered,hint,prior,view)
        prompt=message(item,allowed,prior,hint,view)
        assert sha((instructions(r['recallFirst'])+'\n'+prompt).encode())==c['requestHash']
        assert c['action'] in allowed or c['action']=='invalid'
        assert 0<c['output']<=LIMIT and 0<c['input']<CTX-c['output']
        if c['action']=='recall':
            assert i==0 and arm=='optional'
            triggered=True
            prior=item['oldCall'] if eligible else None
            hint=not eligible
        elif c['action']=='inspect':view=current
        else:assert i==len(actions)-1
    assert (r['invoked'],r['delivered'],r['hint'],r['read'])==(triggered,bool(prior),hint,bool(view))
    assert (r['recallMs']>0)==triggered and (r['inspectMs']>0)==bool(view)
    assert (r['writeMs']>0)==(arm!='current')
    assert actions[-1]['action']==r['action'] and (r['action']=='reuse')==r['reused']
    if r['reused']:assert r['code']==prior
    if r['code']:assert sha(r['code'].encode())==r['outputHash']
    g=verify(item,text,r['code'])
    valid=verify(item,text,item['oldCall'])['passed']
    compute=sum(c['requestMs'] for c in actions)
    basic={k:r[k] for k in ('id','model','seed','index','client','arm','read','invoked','delivered','hint','reused',
                              'writeMs','initMs','inspectMs','recallMs','elapsedMs','recallFirst')}
    return dict(**basic,repo=item['repo'],first=actions[0]['action'],turns=len(actions),
        requested=arm=='optional' and triggered,
        category='migration' if not valid else 'stable' if item['control'] else 'body',
        tokens=sum(c['input']+c['output'] for c in actions),passed=g['passed'],reason=g['reason'],
        inferenceMs=compute,onlineMs=compute+r['recallMs']+r['inspectMs'],
        stalePattern=not valid and not g['passed'] and g['matchesOldSyntax'],
        wrongReuse=not g['passed'] and r['reused'])

def group(rows):
    out={}
    for arm,rs in parts(rows,'arm').items():
        z={k:sum(y[k] for y in rs) for k in ('invoked','delivered','reused','requested','read','passed','tokens',
                                             'wrongReuse','stalePattern','hint','turns')}
        z['n']=len(rs)
        z['perSuccess']=z['tokens']/z['passed'] if z['passed'] else None
        z['actions']={k:len(v) for k,v in parts(rs,'first').items()}
        for name in ('onlineMs','inferenceMs','elapsedMs','writeMs','initMs','recallMs','inspectMs'):
            values=[r[name] for r in rs if r[name]>0]
            z[name]=dict(samples=len(values),median=statistics.median(values) if values else None,total=sum(values))
        out[arm]=z
    return out

def effect(rows):
    pairs=parts(rows,'repo','model','client')
    reps=parts(rows,'repo')
    matrices={}
    for arm in ARMS:
        matrices[arm]=np.array([[sum(r[k] for r in reps[key] if r['arm']==arm) for k in ('passed','tokens','onlineMs','elapsedMs')]
                                 for key in sorted(reps)],dtype=float)
    g=draws(len(reps))
    results={}
    for base in ('optional','current'):
        def calc(a,b):
            t,u=a.sum(axis=-2),b.sum(axis=-2)
            with np.errstate(invalid='ignore',divide='ignore'):
                return dict(passDelta=(t[...,0]-u[...,0])/len(pairs),
                  perSuccessSaved=np.where((t[...,0]>0)&(u[...,0]>0),1-(t[...,1]/t[...,0])/(u[...,1]/u[...,0]),np.nan),
                  onlineDeltaMs=(t[...,2]-u[...,2])/len(pairs),totalDeltaMs=(t[...,3]-u[...,3])/len(pairs))
        a,b=matrices['prefetch'],matrices[base]
        originals=calc(a,b)
        variations=calc(a[g],b[g])
        results[base]={k:metric(variations[k],v) for k,v in originals.items()}
    return results

if __name__=='__main__':
    p=argparse.ArgumentParser()
    for k in ('cache','gates','run','output'):p.add_argument('--'+k,type=Path,required=True)
    args=p.parse_args()
    guard=json.loads((args.run/'design.json').read_bytes())
    assert all(sha((HERE/n).read_bytes())==h for n,h in guard['drivers'].items())
    assert sha(PLAN.read_bytes())==guard['plan']
    index={t['id']:t for t in tasks() if t['split']=='test'}
    raw=[json.loads(s) for s in (args.run/'attempts.jsonl').read_bytes().splitlines()]
    rows=[]
    for item,r in zip(allocation(),raw,strict=True):
        assert all(r[k]==v for k,v in item.items())
        rows.append(grade(index[item['id']],r,args.cache,args.gates))
    assert len({r['repo'] for r in rows})==24
    report=dict(episodes=len(rows),arms=group(rows),prefetchVs=effect(rows))
    for field in ('model','client','category','recallFirst'):
        report[field]={str(k):group(v) for k,v in parts(rows,field).items()}
    report['perModelClient']={m:{c:group(rs) for c,rs in parts(mrs,'client').items()}
                              for m,mrs in parts(rows,'model').items()}
    args.output.mkdir()
    emit(args.output/'summary.json',report)
    with (args.output/'scored.jsonl').open('x',encoding='utf8',newline='\n') as out:
        for row in rows:print(json.dumps(row,separators=(',',':')),file=out)
    for a,z in report['arms'].items():print(a,z['passed'],z['requested'],z['delivered'],z['perSuccess'])
