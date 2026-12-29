"""Score only against the new requirement. No literal copy of an old solution is accepted."""
from pathlib import Path
import argparse,ast,collections,hashlib,json
import numpy as np
from prepare import tasks as parent_tasks, source,emit
from transfer import tasks,PLAN,SYSTEM,task_prompt,route,ARMS,HERE
from binding import project,declared,signature
from utility_oracle import verify
from run_agent import sha
from analysis import metric,draws,parts

def load(path):
    return json.loads(path.read_bytes())

def dest(text,symbol,code):
    value=project(text,symbol,code)
    if not value:raise ValueError('unbound target')
    return {entry[1] for entry in json.loads(value)[2]}

def validate(cache):
    parent={t['id']:t for t in parent_tasks() if t['split']=='test'}
    transfers=tasks()
    assert len(transfers)==len({parent[k]['repo'] for k in transfers})==32
    target={}
    for key,item in transfers.items():
        p=parent[key]
        assert not set(p['variables'])&set(item['variables'])
        text=source(p,'new',cache)
        old=source(p,'old',cache)
        assert verify(p,old,p['oldCall'],era='old')['passed']
        assert verify(p,text,p['newCall'])['passed']
        expected={**p,**item,'oldCall':item['newCall']}
        assert verify(expected,text,item['newCall'])['passed']
        assert not verify(expected,text,p['oldCall'])['passed']
        a=dest(text,p['symbol'],p['newCall'])
        b=dest(text,p['symbol'],item['newCall'])
        assert a&b and a!=b
        assert abs(len(b)-len(a))==1 and item['change']==('add' if len(b)>len(a) else 'remove')
        target[key]=expected,p,text
    return target

def grade(args):
    target=validate(args.cache)
    cfg=load(args.run/'design.json')
    for k,file in [('modelDriver',HERE/'local_model.py'),('loop',HERE/'transfer.py'),('design',PLAN),('menu',args.menu)]:
        assert cfg[k]==sha(file.read_bytes())
    menu=load(args.menu)
    log=[json.loads(s) for s in (args.run/'attempts.jsonl').read_bytes().splitlines()]
    rows=[]
    for row,s in zip(log,load(PLAN),strict=True):
        assert all(row[k]==v for k,v in s.items())
        case,old,text=target[row['id']]
        item=menu[row['id']]
        assert item['signature']==signature(declared(text,case['symbol']))
        assert item['oldCall']==old['oldCall'] and item['request']==case['request']
        assert sorted(row['variables'])==sorted(case['variables'])
        show,hint,start=route(row,item)
        assert (row['delivered'],row['hint'],row['autoRead'])==(show,hint,start)
        calls=row['calls']
        assert len(calls) in (1,2) and row['read']==(start or len(calls)>1)
        if len(calls)==2:assert not start and calls[0]['action']=='inspect'
        for step,c in enumerate(calls):
            assert c['requestHash']==sha((SYSTEM+'\n'+task_prompt(row,item,show,hint,bool(start or step))).encode())
            assert 0<c['output']<=112 and 0<c['input']<4096-c['output']
        if row['code']:assert sha(row['code'].encode())==row['outputHash']
        result=verify(case,text,row['code'])
        old_names=set(old['variables'])
        copied=bool(row['code'] and any(isinstance(n,ast.Name) and n.id in old_names for n in ast.walk(ast.parse(row['code'],mode='eval'))))
        rows.append(dict(id=row['id'],model=row['model'],seed=row['seed'],client=row['client'],arm=row['arm'],
            index=row['index'],delivered=show,read=row['read'],repo=case['repo'],symbol=case['symbol'],
            change=case['change'],priorVariable=copied,tokens=sum(c['input']+c['output'] for c in calls),
            passed=result['passed'],reason=result['reason'],turns=len(calls),elapsedMs=row['elapsedMs']))
    return rows

def totals(rows):
    out={}
    for arm,group in parts(rows,'arm').items():
        s={k:sum(r[k] for r in group) for k in ['delivered','read','tokens','passed','priorVariable','turns']}
        s.update(n=len(group),perSuccess=s['tokens']/s['passed'] if s['passed'] else None,
                 failures=dict(collections.Counter(r['reason'] for r in group if not r['passed'])))
        out[arm]=s
    return out

def compare(rows):
    records=parts(rows,'repo','model','seed')
    groups={k:{s['arm']:s for s in group} for k,group in records.items()}
    assert all(len(records[k])==len(arms)==len(ARMS) for k,arms in groups.items())
    result={}
    for a,b in [('plus','current'),('review','current'),('review','m4'),('version','review'),('plus','review')]:
        keys=sorted(set(r['repo'] for r in rows))
        samples=draws(len(keys))
        counts=np.array([[sum(pair[arm][field] for k,pair in groups.items() if k[0]==repo)
                          for arm in [a,b] for field in ['passed','tokens']] for repo in keys],dtype=float)
        per=len(groups)/len(keys)
        assert all(sum(k[0]==repo for k in groups)==per for repo in keys)
        def metrics(data):
            total=data.sum(axis=-2)
            ca,ta,cb,tb=[total[...,j] for j in range(4)]
            with np.errstate(divide='ignore',invalid='ignore'):
                return (ca-cb)/len(groups),np.where((ca>0)&(cb>0),1-(ta/ca)/(tb/cb),np.nan)
        effect,cost=metrics(counts)
        raw,raw_cost=metrics(counts[samples])
        result[a+'Vs'+b]=dict(passDelta=metric(raw,effect),tokenSaving=metric(raw_cost,cost),repos=len(keys),
            pairs=len(groups),wins=sum(int(d[a]['passed'] and not d[b]['passed']) for d in groups.values()),
            losses=sum(int(d[b]['passed'] and not d[a]['passed']) for d in groups.values()))
    return result

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    for name in ['cache','menu','run','output']:parser.add_argument('--'+name,required=True,type=Path)
    args=parser.parse_args()
    rows=grade(args)
    report={'n':len(rows),'arms':totals(rows),'contrasts':compare(rows)}
    for field in ['model','seed','change']:
        report[field]={key:dict(arms=totals(g),contrasts=compare(g)) for key,g in parts(rows,field).items()}
    args.output.mkdir()
    emit(args.output/'summary.json',report)
    with (args.output/'scored.jsonl').open('x',encoding='utf-8',newline='\n') as out:
        for row in rows:print(json.dumps(row,separators=(',',':')),file=out)
    for arm,v in report['arms'].items():print(arm,v['passed'],v['n'],v['priorVariable'],v['perSuccess'])
