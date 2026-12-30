"""Freeze a follow-up, then run real, independent desktop process pairs."""
from pathlib import Path
from collections import Counter
import argparse
import json
import random
import sys
import time
import warnings
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import cases
from study import warm, MODELS
from vscode_lab import sha, put, load, run_process, executable, initialize, install, session, copy_stage

PACKAGE='46da38b0a86524e99fd1176c88c9fe2c77921d922b8ac0e78bf856d36349beed'
ARMS=['no_context','discretionary','forced','push','product']
BLOCKS=[(0,40111),(1,40111),(1,40112),(0,40112)]
PLAN=HERE/'effect-order.json'
SOURCES=('effect-plan.md','effects.py','effect_actor.py','effect-runner.cjs','study.py','vscode_lab.py',
         'extension-runner.cjs','cases.py','../utility/local_model.py')

def roster(cache):
    result={key:row for key,row in cases.catalog().items() if row['category'] in ('body','transfer')}
    for name,t in cases.TASKS.items():
        if t['control'] or name in cases.CUE_CASES: continue
        old,new=[cases.pinned_source(t[era],cache).decode('utf-8-sig') for era in ('old','new')]
        assert cases.verify(t,old,t['oldCall'],era='old')['passed']
        assert cases.verify(t,new,t['newCall'])['passed']
        if cases.verify(t,new,t['oldCall'])['passed']:continue
        key=cases.identifier('migration',name)
        assert key not in result
        result[key]=dict(id=key,category='migration',parent=name,repo=t['repo'],symbol=t['symbol'])
    assert Counter(x['category'] for x in result.values())=={'body':8,'transfer':8,'migration':14}
    return dict(sorted(result.items()))

def allocation(rows):
    rng=random.Random(8171)
    order=ARMS[:]
    rng.shuffle(order)
    result=[]
    # Rotate four different starting positions across model × seed blocks.
    for idx,(m,seed) in enumerate(BLOCKS):
        for arm in order[idx:]+order[:idx]:
            ids=sorted(rows)
            rng.shuffle(ids)
            result.append(dict(pair=len(result)+1,model=MODELS[m],seed=seed,arm=arm,ids=ids))
    return result

def pilot():
    ids=[k for k,r in cases.catalog().items() if r.get('scenario') in
        ('body','rename-keyword','positional-only','default','unchanged')]
    assert len(ids)==5
    return [dict(pair=i+1,model=MODELS[0],seed=919,arm=arm,ids=ids) for i,arm in enumerate(ARMS)]

def inputs(rows,cache,materials):
    for key,row in rows.items():
        data=cases.material(row,cache)
        base=materials/key
        for stage,source,body,meta in [('s1','old','first','host'),('s2','new','current','brief')]:
            assert (base/stage/'policy.py').read_bytes()==data[source]
            assert (base/stage/'adapter.py').read_bytes()==data[body]
            assert (base/(stage+'.json')).read_bytes()==cases.encoded(data[meta])
        assert data['host']['example'] not in json.dumps(data['brief'])

def session_two(home,block,entries,host):
    settings=load(host)
    config=dict(phase='receive',entries=entries,model=block['model'],seed=block['seed'],arm=block['arm'],
                host=str(host),port=settings['port'],python=sys.executable)
    (home/'control.json').write_bytes(cases.encoded(config))
    argv=[str(executable()),'--user-data-dir='+str(home/'profile'),'--extensions-dir='+str(home/'extensions'),
          '--skip-release-notes','--skip-welcome','--disable-telemetry','--disable-updates','--disable-background-networking',
          '--disable-gpu','--new-window','--disable-workspace-trust','--extensionDevelopmentPath='+str(home/'driver'),
          '--extensionTestsPath='+str(HERE/'effect-runner.cjs'),str(home/'fixture')]
    start=time.time_ns()
    pid,elapsed=run_process(home,argv,'code-receive.log',1200)
    exit_time=time.time_ns()
    result=load(home/'session-receive.json')
    result.update(appPid=pid,appSessionMs=elapsed,installed=True,startedNs=start,exitedNs=exit_time,exitCode=0)
    return result

def paired(home,pack,materials,block,host):
    initialize(home,pack)
    automatic=block['arm'] not in ('discretionary','forced')
    profile=home/'profile/User/settings.json'
    settings=load(profile)
    settings['kairos.automaticDelivery']=automatic
    profile.write_bytes(cases.encoded(settings))
    mode='mapped_plus' if block['arm']=='product' else 'binding'
    config=[dict(id=key,arm=mode) for key in block['ids']]
    earlier=copy_stage(home,materials,config,'s1')
    a=session(home,pack,'seed',earlier)
    current=copy_stage(home,materials,config,'s2')
    install(home,pack)
    b=session_two(home,block,current,host)
    assert b['production'] and b['automatic']==automatic and a['extensionActive'] and b['extensionActive']
    assert a['pid']!=b['pid'] and a['appPid']!=b['appPid'] and a['exitedNs']<b['startedNs']
    assert [r['id'] for r in a['events']]==[r['id'] for r in b['events']]==block['ids']
    assert all(e['steps'] and e['mode']=='binding' for e in b['events'])
    put(home/'pair.json',dict(seed=a,receive=b))
    put(home/'complete.json',dict(pair=block['pair'],receipt=sha((home/'pair.json').read_bytes())))

def pin(ready,pack,probe=False):
    vsix=sha((pack/'kairos-call-memory.vsix').read_bytes())
    assert vsix==PACKAGE and ready['disabled'] and ready['cloudOffMessage']
    return dict(vsix=vsix,models=ready['models'],ollama=ready['version'],pilot=probe,
                assignment=sha(PLAN.read_bytes()),harness={p:sha((HERE/p).read_bytes()) for p in SOURCES})

def run(args):
    plan=load(PLAN)
    if args.probe:
        jobs=pilot()
        inputs({k:cases.catalog()[k] for k in jobs[0]['ids']},args.cache,args.materials)
    else:
        rows=roster(args.cache)
        jobs=allocation(rows)
        assert plan==dict(cases=list(rows.values()),pairs=jobs)
        inputs(rows,args.cache,args.materials)
    record=pin(load(args.host),args.pack,args.probe)
    args.run.mkdir(exist_ok=True,parents=True)
    design=args.run/'design.json'
    if design.exists():assert load(design)==record
    else:put(design,record)
    model=None
    try:
        for config in jobs:
            home=args.run/('pair-%02d'%config['pair'])
            if (args.run/'pause').exists():break
            if (home/'complete.json').exists():
                assert load(home/'complete.json')==dict(pair=config['pair'],receipt=sha((home/'pair.json').read_bytes()))
                continue
            if home.exists():raise RuntimeError('Keep incomplete trials separate before resuming')
            if not model or model.model!=config['model']:
                if model:model.unload()
                model,_=warm(args.host,config['model'])
            paired(home,args.pack,args.materials,config,args.host)
            print('complete',home.name,'n',len(config['ids']),'policy',config['arm'],flush=True)
    finally:
        if model:model.unload()

if __name__=='__main__':
    if not __debug__:raise RuntimeError('Do not disable verification')
    parser=argparse.ArgumentParser()
    for k in ('cache','materials','host','pack','run'):
        parser.add_argument('--'+k,required=k in ('cache','materials'),type=lambda x:Path(x).resolve())
    parser.add_argument('--freeze',action='store_true')
    parser.add_argument('--probe',action='store_true')
    opts=parser.parse_args()
    with warnings.catch_warnings():
        warnings.simplefilter('ignore',SyntaxWarning)
        if opts.freeze:
            selected=roster(opts.cache)
            lock=dict(cases=list(selected.values()),pairs=allocation(selected))
            if PLAN.exists():assert load(PLAN)==lock
            else:put(PLAN,lock)
            if not opts.materials.exists():cases.build(list(selected.values()),opts.cache,opts.materials)
            inputs(selected,opts.cache,opts.materials)
            print('tasks',len(selected),'repos',len(set(x['repo'] for x in selected.values())),
                  'assignment',sha(PLAN.read_bytes()))
        else:run(opts)
