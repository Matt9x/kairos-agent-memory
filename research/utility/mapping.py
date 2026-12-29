"""Post-transfer diagnostic. Only the previous example and current API are available at inference."""
import argparse, ast, json, os, random, time
from pathlib import Path
from local_model import LocalModel, request_local, MODELS, LIMIT, CTX
from run_agent import sha, HERE
from transfer import PLAN as PARENT_PLAN

PLAN=HERE/'data/order-mapping.json'
SYSTEM="""Maintain a Python adapter. Match each local variable to its formal parameter using the CURRENT declaration. Return only a JSON object with each variable as a key and one exact formal parameter name as its value. Use a different parameter for each variable. A past example, if present, is for a different request. Use it only when relevant."""
def design():
    parent=json.loads(PARENT_PLAN.read_bytes())
    plan=[]
    for b,(model,seed) in enumerate([(0,291207),(1,291207),(1,291208),(0,291208)]):
        subset=[item for item in parent if item['arm']=='current' and item['model']==MODELS[model] and item['seed']==seed-2]
        rng=random.Random(8997+b)
        rng.shuffle(subset)
        assert len(subset)==32
        for i,item in enumerate(subset):
            for arm in (['plus','current'] if i%2==0 else ['current','plus']):
                plan.append(dict(id=item['id'],client=item['client'],variables=item['variables'],model=item['model'],
                                 seed=seed,block=b,arm=arm,index=len(plan)))
    assert len(plan)==256
    return plan

def fields(item):
    decl=ast.parse('def '+item['signature']+': pass').body[0].args
    assert not decl.posonlyargs and not decl.kwarg
    return [n.arg for n in decl.args+decl.kwonlyargs]

def payload(item,row):
    names=fields(item)
    schema={'type':'object','properties':{name:{'type':'string','enum':names} for name in row['variables']},
            'required':row['variables'],'additionalProperties':False}
    text=('Project: '+item['repo']+' release '+item['targetVersion']+', callable '+item['symbol']+
          '.\nNew request: '+item['request']+'\nLocal variables: '+', '.join(row['variables']))
    deliver=row['arm']=='plus' and item['decisions']['review'][row['client']]
    if deliver:text+='\nPrevious example for a different task at '+item['sourceVersion']+': '+item['oldCall']
    text+='\nCurrent declaration: '+item['signature']+'\nOnly output the variable-to-parameter map.'
    return {'model':row['model'],'stream':False,'format':schema,'keep_alive':'3m',
            'messages':[{'role':'system','content':SYSTEM},{'role':'user','content':text}],
            'options':{'seed':row['seed'],'temperature':0.2,'num_ctx':CTX,'num_predict':LIMIT,'num_gpu':99,'num_thread':4}},deliver

def render(variables,formal,proposal):
    if type(proposal) is not dict or set(proposal)!=set(variables):return ''
    if any(type(k) is not str or k not in formal for k in proposal.values()):return ''
    if len(set(proposal.values()))!=len(variables):return ''
    return 'api('+', '.join(proposal[v]+'='+v for v in variables)+')'

def request_hash(data):
    return sha(json.dumps(data,sort_keys=True).encode())

def ask(engine,item,row):
    body,show=payload(item,row)
    start=time.perf_counter()
    r=request_local(engine.port,'chat',body)
    duration=round(1000*(time.perf_counter()-start),3)
    assert r['model']==row['model'] and r['done'] and r['prompt_eval_count']+r['eval_count']<CTX
    text=r['message']['content']
    try:answer=json.loads(text)
    except ValueError:answer={}
    code=render(row['variables'],fields(item),answer) if r['done_reason']=='stop' else ''
    usage={'input':r['prompt_eval_count'],'output':r['eval_count'],'end':r['done_reason'],'requestMs':duration,
           'requestHash':request_hash(body),'action':'map'}
    return dict(row,calls=[usage],delivered=show,code=code,outputHash=sha(code.encode()),mapHash=sha(text.encode()))

def run(args):
    plan=design()
    assert plan==json.loads(PLAN.read_bytes())
    assert sha(args.menu.read_bytes())=='10c3c2ac54e64d5de388c74552bb18fdca37902bcd6e59c7f878419fa23304b9'
    menu=json.loads(args.menu.read_bytes())
    settings=json.loads(args.host.read_bytes())
    dest=args.run
    dest.mkdir(parents=True,exist_ok=True)
    seal=dict(models=settings['models'],ollama=settings['version'],menu=sha(args.menu.read_bytes()),design=sha(PLAN.read_bytes()),
              modelDriver=sha((HERE/'local_model.py').read_bytes()),loop=sha(Path(__file__).read_bytes()))
    lock=dest/'design.json'
    if lock.exists():assert json.loads(lock.read_bytes())==seal
    else:lock.write_text(json.dumps(seal,indent=2))
    log=dest/'attempts.jsonl'
    prior=[] if not log.exists() else [json.loads(line) for line in log.read_bytes().splitlines()]
    for i,r in enumerate(prior):assert all(r[k]==v for k,v in plan[i].items())
    engine=None
    try:
        with log.open('a',encoding='utf8',newline='\n') as out:
            for row in plan[len(prior):]:
                if (dest/'pause').exists():break
                if not engine or engine.model!=row['model']:
                    if engine:engine.unload()
                    engine=LocalModel(args.host,row['model'])
                    engine.ask('Write a call api(data) where data is a single positional value.',['write'],7)
                    info=engine.resident()
                    assert info['gpuBytes']>=3900000000
                    print('ready',info,flush=True)
                    with (dest/'startup.jsonl').open('a') as status:print(json.dumps(dict(startIndex=row['index'],**info)),file=status)
                item=menu[row['id']]
                try:r=ask(engine,item,row)
                except Exception as exc:
                    with (dest/'interruptions.jsonl').open('a') as s:print(json.dumps(dict(index=row['index'],error=type(exc).__name__)),file=s)
                    raise
                out.write(json.dumps(r,separators=(',',':'))+'\n')
                out.flush()
                if (row['index']+1)%16==0:
                    os.fsync(out.fileno())
                    print('progress',row['index']+1,'of',len(plan),flush=True)
                time.sleep(.22)
    finally:
        if engine:engine.unload()

if __name__=='__main__':
    ap=argparse.ArgumentParser()
    ap.add_argument('--freeze',action='store_true')
    for arg in ['host','menu','run']:ap.add_argument('--'+arg,type=Path)
    args=ap.parse_args()
    if args.freeze:
        x=(json.dumps(design(),separators=(',',':'))+'\n').encode()
        if PLAN.exists():assert PLAN.read_bytes()==x
        else:PLAN.write_bytes(x)
        print(len(design()),sha(x))
    else:run(args)
