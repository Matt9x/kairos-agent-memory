"""Post-hoc format diagnostic only. Never edits an old answer or score.
Replay one request per unique (model, seed, request, response hash). Only classify
the reply if its digest is identical to the previously filtered answer.
"""
import argparse,ast,hashlib,json,re,time
from collections import Counter,defaultdict
from pathlib import Path
from run_agent import prompt,routing,sha,safe_answer
from local_model import MODELS,LocalModel,SYSTEM

def classify(code):
    if not code:return 'empty'
    if code.lstrip().startswith('return '):return 'return_prefix'
    if '```' in code:return 'markdown'
    try:expr=ast.parse(code,mode='eval').body
    except (RecursionError,SyntaxError,ValueError):return 'unparseable_expression'
    if not isinstance(expr,ast.Call):return 'not_call'
    if not isinstance(expr.func,ast.Name):return 'attribute_or_complex_callee'
    if expr.func.id!='api':return 'different_callee'
    if any(not isinstance(v,ast.Name) for v in expr.args+[kw.value for kw in expr.keywords]):return 'non_variable_argument'
    return 'other_forbidden_syntax'


def main(args):
    menus=json.loads(args.menu.read_bytes())
    rows=[json.loads(s) for s in args.attempts.read_bytes().splitlines()]
    if sha(args.attempts.read_bytes())!='7745835959e2ac5fe5b0d5ca71b68e79424230c4f056f5b74008be2882e2be98':
        raise ValueError('This optional diagnostic targets the published run only')
    target=defaultdict(list)
    for r in rows:
        if not r['code']:
            target[(r['model'],r['seed']+(len(r['calls'])-1)*1101,r['calls'][-1]['requestHash'],r['outputHash'])].append(r)
    assert sum(map(len,target.values()))==256 and len(target)==189
    report=[]
    for name in MODELS:
        engine=LocalModel(args.host,name)
        try:
            engine.ask('Write a call api(data) where data is a single positional value.',['write'],7)
            info=engine.resident()
            assert info['gpuBytes']>=3900000000
            print('ready',info,flush=True)
            for (model,seed,priorRequest,previous),group in target.items():
                if model!=name:continue
                row=group[0]
                item=menus[row['id']]
                hit,hint,auto=routing(item,row['arm'],row['client'])
                current=auto or len(row['calls'])>1
                msg=prompt(item,hit,hint,current)
                assert sha((SYSTEM+'\n'+msg).encode())==priorRequest
                allowed=([] if current else ['inspect'])+(['reuse'] if hit else [])+['write']
                action,code,usage=engine.ask(msg,allowed,seed)
                identical=sha(code.encode())==previous and action==row['action']
                reason=classify(code) if identical else 'unresolved'
                if identical:assert not safe_answer(code)
                report.append({'indices':[r['index'] for r in group],'matched':identical,
                 'reason':reason,'model':model,'requestHash':priorRequest,'outputHash':previous,'input':usage['input'],'output':usage['output']})
                time.sleep(.22)
                if len(report)%25==0:print('replays',len(report),flush=True)
        finally:engine.unload()
    counts=Counter(item['reason'] for item in report for _ in item['indices'])
    answer=dict(scope='non-scoring hash recheck',replayed=len(report),episodes=256,
                inputHash=sha(args.attempts.read_bytes()),counts=dict(counts),rows=report)
    with args.output.open('x',encoding='utf8') as out:json.dump(answer,out,indent=2,sort_keys=True)
    print(dict(counts))

if __name__=='__main__':
    ap=argparse.ArgumentParser()
    for f in ['attempts','menu','host','output']:ap.add_argument('--'+f,type=Path,required=True)
    main(ap.parse_args())
