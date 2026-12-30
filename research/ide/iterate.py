"""Fresh, balanced build-to-build comparison in real desktop sessions."""
import argparse, json, sys, random, time
from pathlib import Path
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import cases, effects, vscode_lab as lab
from collect import load, sha, check

VERSIONS=['0.2.0','0.2.1']
DIGESTS={VERSIONS[0]:effects.PACKAGE,VERSIONS[1]:'622831ed84760e51434e1e0c1d8df185e01abf7ded3a238787c48241c9fb3114'}
FILES=['iteration-plan.md','iteration-runner.cjs','iterate.py','effects.py','extension-runner.cjs','vscode_lab.py']

def order():
    result=[]
    rng=random.Random(61405)
    ids=sorted(x['id'] for x in load(effects.PLAN)['cases'])
    check(len(set(ids))==len(ids)==30,'tasks')
    for i,(model,seed) in enumerate([(0,61201),(1,61201),(1,61202),(0,61202)]):
        keys=ids[:]
        rng.shuffle(keys)
        for build in VERSIONS[::(-1 if i%2 else 1)]:
            result.append(dict(pair=len(result)+1,build=build,model=effects.MODELS[model],seed=seed,ids=keys))
    return result

def paired(home,pack,materials,block,port):
    lab.initialize(home,pack)
    mode=[dict(id=k,arm='mapped_plus') for k in block['ids']]
    first=lab.copy_stage(home,materials,mode,'s1')
    a=lab.session(home,pack,'seed',first)
    second=lab.copy_stage(home,materials,mode,'s2')
    for e in second:
        e['task']={k:e['task'][k] for k in ('key','symbol','request','variables')}
        e['task']['intent']='adapt'
    lab.install(home,pack)
    config=dict(phase='iteration',entries=second,port=port,model=block['model'],seed=block['seed'],build=block['build'])
    (home/'control.json').write_bytes(cases.encoded(config))
    argv=[str(lab.executable()),'--user-data-dir='+str(home/'profile'),'--extensions-dir='+str(home/'extensions'),
          '--skip-release-notes','--skip-welcome','--disable-telemetry','--disable-updates','--disable-background-networking',
          '--disable-gpu','--new-window','--disable-workspace-trust','--extensionDevelopmentPath='+str(home/'driver'),
          '--extensionTestsPath='+str(HERE/'iteration-runner.cjs'),str(home/'fixture')]
    start=time.time_ns()
    pid,elapsed=lab.run_process(home,argv,'code-receive.log',1200)
    end=time.time_ns()
    b=load(home/'session-receive.json')
    b.update(appPid=pid,appSessionMs=elapsed,installed=True,startedNs=start,exitedNs=end,exitCode=0)
    check(a['exitedNs']<start and b['production'] and a['appPid']!=pid and a['pid']!=b['pid'],'restart')
    check([e['id'] for e in b['events']]==block['ids'],'cases')
    lab.put(home/'pair.json',dict(seed=a,receive=b))
    lab.put(home/'complete.json',dict(pair=block['pair'],receipt=sha((home/'pair.json').read_bytes())))

def main(args):
    check(__debug__,'verification_required')
    ready=load(args.host)
    rows=effects.roster(args.cache)
    effects.inputs(rows,args.cache,args.materials)
    packs=dict(zip(VERSIONS,[args.before,args.after]))
    check(all(sha((packs[k]/'kairos-call-memory.vsix').read_bytes())==DIGESTS[k] for k in VERSIONS),'package')
    check(ready['disabled'] and ready['cloudOffMessage'],'local_only')
    plan=dict(order=order(),vsix=DIGESTS,models=ready['models'],ollama=ready['version'],
              harness={k:sha((HERE/k).read_bytes()) for k in FILES})
    args.run.mkdir(exist_ok=True,parents=True)
    pin=args.run/'design.json'
    if pin.exists():check(load(pin)==plan,'changed_conditions')
    else:lab.put(pin,plan)
    model=None
    try:
        for b in plan['order']:
            if (args.run/'pause').exists():break
            folder=args.run/('pair-%02d'%b['pair'])
            if (folder/'complete.json').exists():
                check(load(folder/'complete.json')==dict(pair=b['pair'],receipt=sha((folder/'pair.json').read_bytes())),'receipt')
                continue
            check(not folder.exists(),'separate_incomplete_pair')
            if not model or model.model!=b['model']:
                if model:model.unload()
                model,_=effects.warm(args.host,b['model'])
            paired(folder,packs[b['build']],args.materials,b,ready['port'])
            print('complete',folder.name,b['build'],'n',len(b['ids']),flush=True)
    finally:
        if model:model.unload()

if __name__=='__main__':
    p=argparse.ArgumentParser()
    for k in ['host','cache','materials','before','after','run']:
        p.add_argument('--'+k,type=lambda f:Path(f).resolve(),required=True)
    main(p.parse_args())
