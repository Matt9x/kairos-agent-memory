"""Run preallocated local episodes. The hidden checker is absent from this process."""
import argparse, ast, hashlib, json, os, re, sys, time
from pathlib import Path
from local_model import LocalModel, SYSTEM, MODELS

HERE=Path(__file__).resolve().parent

def sha(raw):
    return hashlib.sha256(raw).hexdigest()

def routing(item,arm,client):
    if arm=='none':return False,False,False
    if arm=='version':return True,False,False
    if arm=='current':return False,False,True
    gate='m4' if arm=='m4' else 'review'
    hit=item['decisions'][gate][client]
    hint=not hit and arm!='nohint'
    auto=not hit and arm=='eager'
    return hit,hint,auto

def prompt(item,delivered,hint,view):
    p=('Target: '+item['repo']+' release '+item['targetVersion']+', callable '+item['symbol']+
       '.\nIssue: '+item['request']+'\nLocal variables: '+', '.join(item['variables'])+
       '.\nComplete the return expression: def adapt(api, '+', '.join(item['variables'])+'): return ...')
    if delivered:
        p+='\nPrior example at '+item['sourceVersion']+': '+item['oldCall']
    if hint:
        p+='\nEvidence changed. Prior example withheld. Check the current declaration.'
    if view:
        p+='\nCurrent declaration (optional defaults abbreviated): '+item['signature']
    actions=(['inspect'] if not view else [])+(['reuse'] if delivered else [])+['write']
    return p+'\nAvailable actions: '+', '.join(actions)+'. Your code must start with api( when writing.'


def safe_answer(code):
    """Never execute responses. Keep only one call in a restricted expression grammar."""
    if not isinstance(code,str) or len(code)>2048 or not re.fullmatch(r'[a-zA-Z0-9_()=, \t]+',code):return ''
    try:
        call=ast.parse(code,mode='eval').body
    except (ValueError,SyntaxError,RecursionError,MemoryError):return ''
    if not isinstance(call,ast.Call) or not isinstance(call.func,ast.Name) or call.func.id!='api':return ''
    if not all(isinstance(v,ast.Name) for v in [*call.args,*[k.value for k in call.keywords]]):return ''
    return code

def episode(engine,row,item):
    delivered,hint,auto=routing(item,row['arm'],row['client'])
    view=auto
    calls=[]
    start=time.perf_counter()
    action,code='invalid',''
    for step in range(2):
        p=prompt(item,delivered,hint,view)
        allowed=([] if view else ['inspect'])+(['reuse'] if delivered else [])+['write']
        action,code,cost=engine.ask(p,allowed,row['seed']+step*1101)
        calls.append(dict(cost,action=action,requestHash=sha((SYSTEM+'\n'+p).encode())))
        if action!='inspect':break
        assert not view
        view=True
    if action=='reuse':
        assert delivered
        code=item['oldCall']
    return dict(row,delivered=delivered,hint=hint,autoRead=auto,read=view,
                reused=action=='reuse',action=action,code=safe_answer(code),
                outputHash=sha(code.encode()),calls=calls,elapsedMs=round((time.perf_counter()-start)*1000,3))

def run(args):
    menu=json.loads(args.menu.read_bytes())
    design=HERE/('data/order-'+args.split+'.json')
    plan=json.loads(design.read_bytes())
    cfg=json.loads(args.host.read_bytes())
    assert set(menu)=={row['id'] for row in plan}
    args.run.mkdir(parents=True,exist_ok=True)
    seal={name:sha(path.read_bytes()) for name,path in {'design':design,'menu':args.menu,
          'modelDriver':HERE/'local_model.py','loop':Path(__file__)}.items()}
    seal.update(models=cfg['models'],ollama=cfg['version'],split=args.split)
    lock=args.run/'design.json'
    if lock.exists():assert json.loads(lock.read_bytes())==seal
    else:lock.write_text(json.dumps(seal,indent=2))
    log=args.run/'attempts.jsonl'
    previous=[] if not log.exists() else [json.loads(line) for line in log.read_bytes().splitlines()]
    for i,r in enumerate(previous):assert all(r[k]==v for k,v in plan[i].items())
    done=len(previous)
    print('resume',done,'of',len(plan),flush=True)
    engine=None
    try:
        with log.open('a',encoding='utf-8',newline='\n') as f:
            for row in plan[done:]:
                if (args.run/'pause').exists():break
                if not engine or engine.model!=row['model']:
                    if engine:engine.unload()
                    engine=LocalModel(args.host,row['model'])
                    # Fixed non-task warm-up. Accounting excludes this one-time startup.
                    engine.ask('Write a call api(data) where data is a single positional value.',['write'],7)
                    memory=engine.resident()
                    print('ready',memory,flush=True)
                    with (args.run/'startup.jsonl').open('a') as status:
                        print(json.dumps(dict(startIndex=row['index'],**memory)),file=status)
                    if memory['gpuBytes']<3_900_000_000:
                        raise RuntimeError('GPU residency too low to start this block')
                try:
                    result=episode(engine,row,menu[row['id']])
                except Exception as e:
                    with (args.run/'interruptions.jsonl').open('a') as out:
                        print(json.dumps(dict(index=row['index'],error=type(e).__name__)),file=out)
                    raise
                f.write(json.dumps(result,separators=(',',':'))+'\n')
                f.flush()
                done+=1
                if done%35==0 or done==len(plan):
                    os.fsync(f.fileno())
                    print('progress',done,'of',len(plan),flush=True)
    finally:
        if engine:engine.unload()

if __name__=='__main__':
    ap=argparse.ArgumentParser()
    ap.add_argument('split',choices=['development','test'])
    for arg in ['host','menu','run']:ap.add_argument(arg,type=Path)
    run(ap.parse_args())
