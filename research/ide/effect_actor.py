"""A separate, local-only direct writer. No grading code, workspace reads or model history."""
from __future__ import annotations
import ast
import hashlib
import json
import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'utility'))
from local_model import LocalModel, SYSTEM, CTX, LIMIT

def simple(text, variables):
    if not text or len(text)>2048 or not text.isascii() or any(c in text for c in '\r\n\0#'):
        return False
    try:
        expr=ast.parse(text,mode='eval').body
    except (ValueError,SyntaxError,RecursionError):
        return False
    if not isinstance(expr,ast.Call) or not isinstance(expr.func,ast.Name) or expr.func.id!='api':
        return False
    keys=[k.arg for k in expr.keywords]
    args=expr.args+[k.value for k in expr.keywords]
    return (all(keys) and len(set(keys))==len(keys) and all(isinstance(a,ast.Name) for a in args)
        and sorted(a.id for a in args)==sorted(variables))

def message(r):
    task=r['task']
    assert set(task)=={'repo','targetVersion','symbol','variables','request'}
    assert set(r)<={'task','signature','example','ask','blocked'}
    lines=['Target: '+task['repo']+' release '+task['targetVersion']+', callable '+task['symbol']+'.',
           'Request: '+task['request'],'Local variables: '+', '.join(task['variables'])]
    actions=['write']
    if r.get('ask'):
        assert not r.get('example') and not r.get('signature')
        lines.append('You may request the current editor evidence once with inspect, or write immediately.')
        actions=['inspect','write']
    if r.get('blocked'):
        assert not r.get('example')
        lines.append('The previous example was withheld after a source change.')
    if r.get('example'):
        lines.append('Previous example: '+r['example'])
    if r.get('signature'):
        lines.append('Current declaration (optional defaults abbreviated): '+r['signature'])
    lines.append('Available actions: '+', '.join(actions)+'.')
    return '\n'.join(lines), actions

def step(engine,seed,r):
    prompt,actions=message(r)
    stamp=hashlib.sha256(json.dumps([engine.model,engine.digest,seed,CTX,LIMIT,SYSTEM,prompt,actions],
                      ensure_ascii=False,separators=(',',':')).encode()).hexdigest()
    action,code,stats=engine.ask(prompt,actions,seed)
    assert stats['input']>0 and 0<=stats['output']<=LIMIT
    if action=='write' and not simple(code,r['task']['variables']):
        action,code='invalid',''
    return dict(action=action,code=code,requestHash=stamp,inputTokens=stats['input'],
                outputTokens=stats['output'],modelMs=stats['requestMs'])

if __name__=='__main__':
    model=LocalModel(sys.argv[1],sys.argv[2])
    seed=int(sys.argv[3])
    for line in sys.stdin:
        data=json.loads(line)
        print(json.dumps(step(model,seed,data)),flush=True)
