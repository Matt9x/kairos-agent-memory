"""Independent AST-only binding audit. No execution, import or compilation of upstream or model code."""
import argparse, ast, collections, hashlib, json, warnings
from pathlib import Path


def require(flag, what):
    if not flag:
        raise ValueError(what)


def sha(payload):
    return hashlib.sha256(payload).hexdigest()


def signature(cache, item, symbol):
    path = (cache/item['sha']/item['path']).resolve()
    require(path.is_relative_to(cache.resolve()), 'input containment')
    raw = path.read_bytes()
    require(sha(raw)==item['sha256'], 'source checksum')
    with warnings.catch_warnings():
        warnings.simplefilter('ignore', SyntaxWarning)
        # Nothing from the AST is resolved or evaluated.
        nodes = ast.parse(raw.decode('utf-8-sig')).body
    parts=symbol.split('.')
    for prefix in parts[:-1]:
        found=[x for x in nodes if isinstance(x,ast.ClassDef) and x.name==prefix]
        require(len(found)==1, 'class identity')
        nodes=found[0].body
    found=[x for x in nodes if isinstance(x,(ast.FunctionDef,ast.AsyncFunctionDef)) and x.name==parts[-1]]
    require(len(found)==1,'function identity')
    fn=found[0]
    decorators=[]
    for d in fn.decorator_list:
        while isinstance(d,ast.Call):d=d.func
        decorators.append(getattr(d,'attr',getattr(d,'id','')))
    require(not {'property','overload'}.intersection(decorators), 'ambiguous declaration')
    f=fn.args
    require(f.kwarg is None, 'kwargs outside audited corpus')
    positional = [x.arg for x in f.posonlyargs]+[x.arg for x in f.args]
    can_name = {x.arg for x in f.args+f.kwonlyargs}
    needed = set(positional[:len(positional)-len(f.defaults)])
    needed.update(p.arg for p,default in zip(f.kwonlyargs,f.kw_defaults,strict=True) if default is None)
    if len(parts)>1 and 'staticmethod' not in decorators:
        require(positional and positional[0] in {'self','cls'}, 'receiver')
        receiver=positional.pop(0)
        can_name.discard(receiver)
        needed.discard(receiver)
    return positional, can_name, needed, f.vararg is not None


def parse_call(code, names):
    if not code: return None,'invalid_length'
    try: body=ast.parse(code,mode='eval').body
    except (SyntaxError, ValueError):return None,'invalid_syntax'
    if not (isinstance(body,ast.Call) and isinstance(body.func,ast.Name) and body.func.id=='api'):
        return None,'invalid_callee'
    if any(not isinstance(x,ast.Name) for x in [*body.args,*(kw.value for kw in body.keywords)]):
        return None,'invalid_expression'
    args=[x.id for x in body.args]
    kw={k.arg:k.value.id for k in body.keywords}
    if None in kw or len(kw)!=len(body.keywords):return None,'invalid_keywords'
    if sorted([*args,*kw.values()])!=sorted(names):return None,'invalid_variables'
    return (args,kw),None


def destinations(sig, actual):
    if actual is None:return None
    positional,can_name,needed,variable=sig
    args,kw=actual
    if len(args)>len(positional) and not variable:return None
    used=set(positional[:len(args)])
    if not set(kw)<=can_name or used.intersection(kw):return None
    if needed - used - set(kw):return None
    # Name-based mapping is one-to-one because each variable must appear exactly once.
    assignment={v:('parameter',k) for k,v in kw.items()}
    assignment.update({v:('parameter',k) for k,v in zip(positional,args)})
    assignment.update({v:('variadic',i) for i,v in enumerate(args[len(positional):])})
    return assignment


def sanity():
    sig=(['left','right'],{'right','flag'},{'left','flag'},True)
    require(destinations(sig,(['a'],{'right':'b','flag':'x'})) ==
            destinations(sig,(['a','b'],{'flag':'x'})), 'keyword equivalence')
    require(destinations(sig,([] ,{'left':'a','flag':'x'})) is None, 'positional only')
    require(destinations(sig,(['a','b'],{'right':'c','flag':'x'})) is None,'duplicate target')
    require(destinations(sig,(['a','b','c','d'],{'flag':'x'})) !=
            destinations(sig,(['a','b','d','c'],{'flag':'x'})), 'variadic order')
    require(destinations(sig,(['a'],{})) is None,'keyword only')


def run(o):
    sanity()
    inputs={'corpus':o.data/'tasks.json','plan':o.data/'order-test.json','attempts':o.attempts,
            'judgments':o.main/'scored.jsonl','labels':o.main/'gates.json'}
    digests={k:sha(p.read_bytes()) for k,p in inputs.items()}
    require(digests['corpus']=='769a74ae75f30214674cff8dd4c0f5f6ce65fc1109c2dbb9e2c528f11ae00d46','tasks')
    require(digests['plan']=='96dcbc8e72d564ba5870754353f6d28d6eed10a55ccf04fc1e110e45dcfb8a33','plan')
    tasks={r['id']:r for r in json.loads(inputs['corpus'].read_bytes()) if r['split']=='test'}
    labels={r['id']:r for r in json.loads(inputs['labels'].read_bytes())['rows']}
    unique=set()
    refs={}
    stats=collections.Counter()
    outcomes=collections.Counter()
    strata=collections.Counter()
    by_arm=collections.Counter()
    for k,t in tasks.items():
        for era in ['old','new']:
            unique.add((t[era]['sha'],t[era]['path'],t[era]['sha256']))
        old,new=[signature(o.cache,t[e],t['symbol']) for e in ('old','new')]
        old_form,new_form=[parse_call(t[e+'Call'],t['variables'])[0] for e in ('old','new')]
        expected=destinations(new,new_form)
        require(expected is not None and destinations(old,old_form) is not None,'unbound reference')
        ok=destinations(new,old_form)==expected
        require(ok==labels[k]['validOldNow'] and ok!=labels[k]['invalid'],'migration label')
        category='migration' if not ok else 'stable' if t['control'] else 'body'
        require(category==labels[k]['category'],'category')
        strata[category]+=1
        refs[k]=new,old_form,new_form,expected
        stats['variadicNew']+=int(new[-1])
    plans=json.loads(inputs['plan'].read_bytes())
    attempts=map(json.loads,inputs['attempts'].read_bytes().splitlines())
    judged=map(json.loads,inputs['judgments'].read_bytes().splitlines())
    mismatches=[]
    for i,(p,a,s) in enumerate(zip(plans,attempts,judged,strict=True)):
        require(p['index']==i and all(a[k]==v for k,v in p.items()),'allocation')
        require(all(a[k]==s[k] for k in ('index','id','model','seed','client','arm')),'scored order')
        if a['code']:require(sha(a['code'].encode())==a['outputHash'],'kept answer integrity')
        k=a['id']
        sig,old,new,expected=refs[k]
        submitted,error=parse_call(a['code'],tasks[k]['variables'])
        result=destinations(sig,submitted)
        passed=result==expected
        reason=error or ('ok' if passed else 'binding_rejected' if result is None else 'binding_mismatch')
        if passed!=s['passed'] or reason!=s['reason'] or s['checks']!=(0 if error else 3):
            mismatches.append(i)
        other=bool(a['code']) and submitted!=old and submitted!=new
        stats['episodes']+=1
        stats['retainedExpressions']+=bool(a['code'])
        stats['passed']+=passed
        stats['previouslyOnlyCheckedByFrozenOracle']+=other
        stats['otherExpressionPass']+=other and passed
        stats['otherExpressionDisagreements']+=other and (passed!=s['passed'] or reason!=s['reason'])
        outcomes[reason]+=1
        by_arm[a['arm']]+=int(passed)
    require(stats['episodes']==1848 and len(tasks)==66,'incomplete study')
    report=dict(result='disagreement' if mismatches else 'consistent',
        inputSHA256=digests,verifiedSourceRecords=len(tasks)*2,distinctVersionedFiles=len(unique),
        categories=dict(strata),counts=dict(stats),reasons=dict(outcomes),passesByArm=dict(by_arm),
        disagreementIndices=mismatches,
        scope='Independent explicit argument destinations. Empty rejected output verified as a recorded failure, not recovered model text. No code execution or validation of dynamic behavior.')
    with o.out.open('x',encoding='utf8',newline='\n') as f: json.dump(report,f,indent=2,sort_keys=True)
    print(report['result'],dict(stats),dict(outcomes),len(unique),len(mismatches))


if __name__=='__main__':
    p=argparse.ArgumentParser()
    for key in ('data','attempts','main','out','cache'):p.add_argument('--'+key,type=Path,required=True)
    run(p.parse_args())
