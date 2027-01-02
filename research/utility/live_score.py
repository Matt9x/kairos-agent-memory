"""Independent logging validation for genuine on-demand MCP trials (three-turn protocol)."""
import argparse,json,statistics
from collections import defaultdict
from pathlib import Path
from binding import declared,signature
from utility_oracle import verify
from prepare import tasks,emit,source,HERE
from live_plan import design,ARMS
from live import request,SYSTEM
from run_agent import sha
from local_model import CTX,LIMIT


def validate(item,r,cache,gates):
    new=source(item,'new',cache)
    call_signature=signature(declared(new,item['symbol']))
    offered=r['arm'] in ('m4','review')
    inspected=r['arm']=='current'
    prior=None
    invoked=blocked=False
    calls=r['calls']
    assert 1<=len(calls)<=3
    for i,c in enumerate(calls):
        allowed=(['recall'] if offered and not invoked and not inspected else [])+(
            [] if inspected else ['inspect'])+(['reuse'] if prior else [])+['write']
        actual=request(item,allowed,prior,blocked,call_signature if inspected else None)
        assert c['requestHash']==sha((SYSTEM+'\n'+actual).encode())
        assert 0<c['output']<=LIMIT and 0<c['input']<CTX-c['output']
        action=c['action']
        assert action in allowed or action=='invalid'
        if action=='recall':
            assert not i
            invoked=True
            key=r['id']+'.'+r['arm']+'.'+r['client']+'.json'
            expected=json.loads((gates/key).read_bytes())
            if expected['hit']:prior=item['oldCall']
            else:blocked=True
        elif action=='inspect':inspected=True
        else:assert i==len(calls)-1
    assert r['offered']==offered and r['invoked']==invoked and r['delivered']==bool(prior) and r['read']==inspected
    assert r['hint']==blocked and r['action']==action and r['reused']==(action=='reuse')
    assert (r['recallMs']>0)==invoked and (r['writeMs']>0)==offered and (r['inspectMs']>0)==inspected
    assert not r['reused'] or r['code']==item['oldCall']
    assert not r['code'] or sha(r['code'].encode())==r['outputHash']
    grade=verify(item,new,r['code'])
    old=verify(item,new,item['oldCall'])
    result={k:r[k] for k in ('model','arm','client','id','seed','index','offered','invoked','delivered',
            'hint','read','reused','writeMs','inspectMs','recallMs','initMs','elapsedMs')}
    result.update(repo=item['repo'],category='migration' if not old['passed'] else 'stable' if item['control'] else 'body',
        passed=grade['passed'],reason=grade['reason'],wrongReuse=r['reused'] and not grade['passed'],
        stalePattern=not old['passed'] and not grade['passed'] and grade['matchesOldSyntax'],
        turns=len(calls),first=calls[0]['action'],last=calls[-1]['action'],
        tokens=sum(c['input']+c['output'] for c in calls),
        inferenceMs=sum(c['requestMs'] for c in calls),firstPrompt=calls[0]['requestHash'])
    return result


def stats(rows):
    def f(rs):
        n=len(rs)
        z={key:sum(r[key] for r in rs) for key in ('passed','offered','invoked','delivered','hint','read','reused',
                     'wrongReuse','stalePattern','tokens','turns')}
        z.update(n=n,perSuccess=z['tokens']/z['passed'] if z['passed'] else None,
                 firstWrite=sum(r['first']=='write' for r in rs),firstInspect=sum(r['first']=='inspect' for r in rs))
        for k in ('elapsedMs','initMs','inferenceMs','writeMs','recallMs','inspectMs'):
            samples=[r[k] for r in rs if r[k]>0]
            z[k]={'n':len(samples),'total':sum(samples),'median':statistics.median(samples) if samples else None}
        return z
    return {a:f([r for r in rows if r['arm']==a]) for a in ARMS}

def summarize(rows):
    pairs=defaultdict(list)
    agents=defaultdict(list)
    for row in rows:
        pairs[row['id'],row['arm'],row['model']].append(row)
        if row['offered']:agents[row['id'],row['model'],row['client']].append(row)
    assert len(pairs)==192 and all(len(pair)==2 and len({r['client'] for r in pair})==2 for pair in pairs.values())
    assert all(len(pair)==2 and len({r['firstPrompt'] for r in pair})==1 for pair in agents.values())
    differences={field:sum(1 for pair in pairs.values() if pair[0][field]!=pair[1][field])
                 for field in ('firstPrompt','invoked','delivered','passed','reused')}
    return dict(episodes=len(rows),repos=len({r['repo'] for r in rows}),arms=stats(rows),
        byClient={key:stats([r for r in rows if r['client']==key]) for key in ['node','python']},
        byModel={key:stats([r for r in rows if r['model']==key]) for key in sorted({r['model'] for r in rows})},
        categories={key:stats([r for r in rows if r['category']==key]) for key in ['migration','body','stable']},
        perModelClient={model:{c:stats([r for r in rows if r['model']==model and r['client']==c]) for c in ['node','python']}
                        for model in sorted({r['model'] for r in rows})},
        clientPairs=len(pairs),clientDisagreement=differences,
        differentInitialDecisionsWithSameMemoryMenu=sum(p[0]['first']!=p[1]['first'] for p in agents.values()))

if __name__=='__main__':
    p=argparse.ArgumentParser()
    for name in ['run','cache','gates','output']:p.add_argument('--'+name,required=True,type=Path)
    args=p.parse_args()
    guard=json.loads((args.run/'design.json').read_bytes())
    assert all(sha((HERE/f).read_bytes())==h for f,h in guard['drivers'].items())
    order=design()
    assert sha((HERE/'data/order-live.json').read_bytes())==guard['plan']
    index={t['id']:t for t in tasks() if t['split']=='test'}
    raw=[json.loads(line) for line in (args.run/'attempts.jsonl').read_bytes().splitlines()]
    results=[]
    for item,r in zip(order,raw,strict=True):
        assert all(r[k]==v for k,v in item.items())
        results.append(validate(index[r['id']],r,args.cache,args.gates))
    summary=summarize(results)
    args.output.mkdir(exist_ok=False)
    with (args.output/'scored.jsonl').open('x',encoding='utf-8',newline='\n') as out:
        for row in results: print(json.dumps(row,separators=(',',':')),file=out)
    emit(args.output/'summary.json',summary)
    for a,d in summary['arms'].items():print(a,d['passed'],d['invoked'],d['delivered'],d['reused'],d['perSuccess'])
