"""Offline scoring. Only this process joins the old/new references to model edits."""
import argparse, ast, hashlib, json, statistics, re, sys
from collections import Counter, defaultdict
from pathlib import Path
from binding import signature, declared
from prepare import CLIENTS, HERE, emit, source, tasks
from run_agent import routing, prompt, sha
from local_model import SYSTEM, LIMIT, CTX
from utility_oracle import verify

HINTED={'sci-03-pivot','sci-11','sci-15'}

def call_shape(value):
    if not value:return None
    call=ast.parse(value,mode='eval').body
    if not isinstance(call,ast.Call) or not isinstance(call.func,ast.Name) or call.func.id!='api':
        return None
    return (tuple(a.id for a in call.args),tuple(sorted((k.arg,k.value.id) for k in call.keywords)))

def read(path):
    return json.loads(path.read_bytes())

def one(path,key):
    return read(path/(key+'.json'))

def classification(t,check):
    if not check['validOldNow']:return 'migration'
    return 'stable' if t['control'] else 'body'

def gate_checks(index,cache,folder):
    observations={}
    for key,t in index.items():
        check=one(folder,key+'.check')
        assert check['id']==key
        old=source(t,'old',cache)
        fresh=source(t,'new',cache)
        assert verify(t,old,t['oldCall'],era='old')['passed']
        assert verify(t,fresh,t['newCall'])['passed']
        assert verify(t,fresh,t['oldCall'])['passed']==check['validOldNow']
        check=dict(check)
        check.update(category=classification(t,check),cli={},arity=len(t['variables']),
                     positionalShortcut=verify(t,fresh,'api('+','.join(t['variables'])+')')['passed'])
        for arm in ['m4','review']:
            entries={c:one(folder,key+'.'+arm+'.'+c) for c in CLIENTS}
            assert len({v['hit'] for v in entries.values()})==1
            assert all((v['id'],v['client'],v['arm'])==(key,c,arm) for c,v in entries.items())
            check['cli'][arm]=entries
            check[arm+'Same']=entries['node']['hit']
        assert check['projectionSame']==check['reviewSame']
        check['invalid']=not check['validOldNow']
        observations[key]=check
    return observations

def summarize_gates(rows):
    def metrics(group,field):
        flipped=[q for q in group if q['invalid']]
        stable=[q for q in group if not q['invalid']]
        return dict(stale=sum(q[field] for q in flipped),flipped=len(flipped),
                    rechecks=sum(not q[field] for q in stable),stable=len(stable))
    def group_stats(group):
        return dict(n=len(group),repositories=len({q['repo'] for q in group}),
                    moved=sum(q['relativeMove'] for q in group),positionalPass=sum(q['positionalShortcut'] for q in group),
                    byBinding={field:metrics(group,field+'Same') for field in ('file','m4','signature','review')})
    return {k:group_stats([q for q in rows if k=='all' or q['category']==k]) for k in ['all','migration','body','stable']}

def score(raw,t,check,cache,menu,v1=False):
    label=t['id']
    name=raw['arm'];client=raw['client']
    if raw.get('order')=='reverse':menu=dict(menu,variables=menu['variables'][::-1])
    hit,hint,auto=routing(menu,name,client)
    assert (hit,hint,auto)==(raw['delivered'],raw['hint'],raw['autoRead'])
    calls=raw['calls']
    assert len(calls) in (1,2)
    if 'position' in raw:assert 0<=raw['position']<7
    if len(calls)>1:assert not auto and calls[0]['action']=='inspect'
    assert raw['read']==(auto or len(calls)==2)
    assert raw['reused']==(raw['action']=='reuse') and (hit or not raw['reused'])
    assert calls[-1]['action']==raw['action']
    if raw['reused']:assert raw['code']==t['oldCall']
    if raw['code']:assert sha(raw['code'].encode())==raw['outputHash']
    for step,c in enumerate(calls):
        if not v1:
            rendered=prompt(menu,hit,hint,bool(auto or step))
            assert sha((SYSTEM+'\n'+rendered).encode())==c['requestHash']
        assert 0<c['input']<CTX and 0<c['output']<=LIMIT and c['input']+c['output']<CTX
    truth=verify(t,source(t,'new',cache),raw['code'])
    wrong=not truth['passed']
    stale=check['invalid'] and wrong and truth['matchesOldSyntax']
    unordered=check['invalid'] and wrong and call_shape(raw['code'])==call_shape(t['oldCall'])
    input_tok=sum(c['input'] for c in calls)
    output_tok=sum(c['output'] for c in calls)
    memory_arm='m4' if name=='m4' else 'review' if name in ('review','nohint','eager') else None
    client_info=check['cli'][memory_arm][client] if memory_arm else None
    tool_ms=(client_info['writeMs']+client_info['observeMs']) if client_info else 0
    inspection=check['inspectMs'] if raw['read'] else 0
    tool_count=int(client_info is not None)*2+int(raw['read'])
    timing=dict(chargedMcpMs=round(tool_ms,3),chargedInspectMs=round(inspection,3),
                inferenceMs=raw['elapsedMs'],estimatedWarmMs=round(raw['elapsedMs']+tool_ms+inspection,3))
    return dict(id=label,repo=t['repo'],owner=t['repo'].split('/')[0].lower(),symbol=t['symbol'],
        model=raw['model'],seed=raw['seed'],client=client,arm=name,index=raw['index'],order=raw.get('order','original'),
        category=check['category'],arity=check['arity'],naturalCue=label in HINTED,
        passed=truth['passed'],reason=truth['reason'],checks=truth['checks'],delivered=hit,hint=hint,
        read=raw['read'],autoRead=auto,reused=raw['reused'],turns=len(calls),tools=tool_count,
        stalePattern=stale,staleUnordered=unordered,wrongReuse=raw['reused'] and wrong,oldSyntax=truth['matchesOldSyntax'],
        staleShown=hit and check['invalid'],sameText=raw['code']==t['oldCall'],
        input=input_tok,output=output_tok,tokens=input_tok+output_tok,firstIn=calls[0]['input'],firstOut=calls[0]['output'],
        nextIn=calls[1]['input'] if len(calls)>1 else 0,nextOut=calls[1]['output'] if len(calls)>1 else 0,
        requestHash=calls[0]['requestHash'],answerHash=raw['outputHash'],**timing)

def load_complete(folder,menu_path,index,split,cache,checks,v1):
    plan=HERE/('data/order-'+split+'.json')
    design=read(folder/'design.json')
    assert sha(plan.read_bytes())==design['design']
    assert sha(menu_path.read_bytes())==design['menu']
    if not v1:
        for file,field in [('local_model.py','modelDriver'),('run_agent.py','loop')]:
            assert sha((HERE/file).read_bytes())==design[field]
    plan=read(plan)
    menu=read(menu_path)
    assert set(menu)==set(index)
    for key,t in index.items():
        view=menu[key]
        assert view['signature']==signature(declared(source(t,'new',cache),t['symbol']))
        assert view['oldCall']==t['oldCall'] and view['variables']==t['variables'] and view['request']==t['request']
        for a in ('m4','review'):
            for c in CLIENTS:assert view['decisions'][a][c]==checks[key]['cli'][a][c]['hit']
    raw=[json.loads(s) for s in (folder/'attempts.jsonl').read_bytes().splitlines()]
    assert len(plan)==len(raw)
    result=[]
    for item,row in zip(plan,raw,strict=True):
        assert all(item[k]==row[k] for k in item)
        key=item['id']
        result.append(score(row,index[key],checks[key],cache,menu[key],v1))
    return result

def main(args):
    index={r['id']:r for r in tasks() if r['split']==('test' if args.split=='sensitivity' else args.split)}
    checks=gate_checks(index,args.cache,args.gates)
    stats=summarize_gates(list(checks.values()))
    output=args.output
    output.mkdir(parents=True,exist_ok=True)
    emit(output/'gates.json',dict(summary=stats,rows=list(checks.values())))
    if args.run:
        result=load_complete(args.run,args.menu,index,args.split,args.cache,checks,args.v1)
        with (output/'scored.jsonl').open('x',encoding='utf-8',newline='\n') as f:
            for row in result:print(json.dumps(row,separators=(',',':')),file=f)
        print('complete',len(result),'episodes;',Counter(r['reason'] for r in result))
    print(stats['all'])

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('split',choices=('test','development','sensitivity'))
    for name in ('cache','gates','output','run','menu'):p.add_argument('--'+name,type=Path,required=name not in ('run','menu'))
    p.add_argument('--v1',action='store_true')
    main(p.parse_args())
