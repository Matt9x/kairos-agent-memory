"""Grade the secondary format-controlled contrast; never run a submitted expression."""
import argparse, json
from pathlib import Path
from mapping import design, payload, request_hash, PLAN, HERE
from run_agent import sha
from transfer_score import validate, verify, emit
from analysis import parts, contrasts
from binding import signature, declared

def score(args):
    targets=validate(args.cache)
    raw=[json.loads(s) for s in (args.run/'attempts.jsonl').read_bytes().splitlines()]
    manifest=json.loads((args.run/'design.json').read_bytes())
    for k,f in [('design',PLAN),('menu',args.menu),('loop',HERE/'mapping.py'),('modelDriver',HERE/'local_model.py')]:
        assert manifest[k]==sha(f.read_bytes())
    menu=json.loads(args.menu.read_bytes())
    rows=[]
    for row,stored in zip(design(),raw,strict=True):
        assert all(stored[k]==v for k,v in row.items())
        task,parent,text=targets[row['id']]
        view=menu[row['id']]
        assert signature(declared(text,task['symbol']))==view['signature']
        assert sorted(task['variables'])==sorted(row['variables'])
        info,delivered=payload(view,row)
        call,=stored['calls']
        assert call['requestHash']==request_hash(info) and delivered==stored['delivered']
        assert sha(stored['code'].encode())==stored['outputHash']
        result=verify(task,text,stored['code'])
        rows.append(dict(id=row['id'],repo=task['repo'],model=row['model'],seed=row['seed'],index=row['index'],
                         arm=row['arm'],client=row['client'],change=task['change'],turns=1,
                         delivered=delivered,passed=result['passed'],reason=result['reason'],
                         tokens=call['input']+call['output'],input=call['input'],output=call['output'],
                         read=True,reused=False,wrongReuse=False,stalePattern=False,requestHash=call['requestHash']))
    return rows

def stats(rows):
    arms={}
    for name,subset in parts(rows,'arm').items():
        z={k:sum(r[k] for r in subset) for k in ('passed','delivered','input','output','tokens','turns','read')}
        z['n']=len(subset)
        z['perSuccess']=z['tokens']/z['passed'] if z['passed'] else None
        z['reasons']={k:len(g) for k,g in parts(subset,'reason').items()}
        arms[name]=z
    out=contrasts(rows,candidate='plus')['current']
    for k in ['stalePatternDelta','wrongReuseDelta','readDelta']:out.pop(k)
    return {'arms':arms,'plusVsCurrent':out}

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    for name in ['cache','menu','run','output']:parser.add_argument('--'+name,required=True,type=Path)
    args=parser.parse_args()
    rows=score(args)
    report=stats(rows)
    for name in ['model','change','seed']:
        report[name]={k:stats(v) for k,v in parts(rows,name).items()}
    args.output.mkdir()
    emit(args.output/'summary.json',report)
    with (args.output/'scored.jsonl').open('x',encoding='utf8',newline='\n') as out:
        for row in rows:print(json.dumps(row,separators=(',',':')),file=out)
    print(report['arms'])
    print(report['plusVsCurrent']['passDelta'])
