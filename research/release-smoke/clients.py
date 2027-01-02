"""Narrow 0.2.4 end-to-end regression on six already scored interfaces, not a new holdout."""
import argparse,collections,sys,importlib.util,warnings
from pathlib import Path
HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[1]
REP=HERE.parent/'replication'
sys.path[:0]=[str(REP),str(HERE.parent/'independent'),str(HERE.parent/'guard-replay')]
import replication,rep_runner,rep_schedule,score_rep,upgrade024
from acquire import read,check,hfile,sha,put
PARENTS=[4,5,13,25,49,101]
MODES=[('codex','omitted'),('codex','auto'),('opencode','auto'),('opencode','omitted')]

def plan():
    catalog=replication.materials.catalog()
    ids=[next(k for k,t in catalog.items() if t['parent']==p) for p in PARENTS]
    return [dict(client=c,intent=m,pair=i,hint=False,arm='guarded',seed=98011,ids=ids)
            for i,(c,m) in enumerate(MODES,1)]

def fixture(mode):
    files=upgrade024.build(ROOT)
    body=files['replication/guarded.cjs']
    if mode=='omitted':
        target=b"api.guardedContext(id,entry.variables,'auto')"
        check(body.count(target)==1,'version')
        body=body.replace(target,b"api.guardedContext(id,entry.variables)")
    return {'guarded.cjs':body,'rep_desktop.py':files['replication/rep_desktop.py']}

def driver(root,mode):
    path=root/'drivers'/mode
    sources=fixture(mode)
    for key,b in sources.items():check(hfile(path/key)==sha(b),'driver_change')
    spec=importlib.util.spec_from_file_location('integration_'+mode,path/'rep_desktop.py')
    mod=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    check(mod.LOCK==upgrade024.VSIX,'unexpected_package')
    return mod

def setup(a):
    check(replication.seal()==read(REP/'seal.json'),'changed_inputs')
    d=plan()
    if a.freeze:
        check(not a.run.exists(),'new_run')
        for mode in ('auto','omitted'):
            for file,data in fixture(mode).items():put(a.run/'drivers'/mode/file,data)
    drivers={m:driver(a.run,m) for m in ('auto','omitted')}
    for m in drivers.values():m.verify_pack(a.guarded)
    rep_schedule.preflight(a.materials)
    receipt=dict(order=d,source=hfile(REP/'seal.json'),extension=upgrade024.VSIX,runner=hfile(Path(__file__)),
          drivers={m:{k:sha(v) for k,v in fixture(m).items()} for m in drivers},
          model=rep_runner.MODEL,weights=rep_runner.MODELS[rep_runner.MODEL])
    if a.freeze:put(a.run/'design.json',receipt)
    check(read(a.run/'design.json')==receipt,'setup_drift')
    print('Checked 24 known-task assignments and both API calls',hfile(a.run/'design.json'),flush=True)
    return d,drivers

def run(a,blocks,drivers):
    check(a.host and read(a.host)['version']=='0.40.23' and
          all(m._program().is_file() for m in rep_runner.provider.CLIENTS.values()),'host')
    a.releases=REP/'dates.json';a.cold=True
    check(not any((a.run/('p%03d'%b['pair'])).exists() for b in blocks),'no_retries')
    engine=rep_runner.Engine(a.host,rep_runner.MODEL)
    previous=rep_runner.rep_desktop
    try:
        for b in blocks:
            # The only difference in the two drivers is the argument on guardedContext.
            rep_runner.rep_desktop=drivers[b['intent']]
            rep_runner.run_pair(a,b,engine)
    finally:
        rep_runner.rep_desktop=previous
        engine.unload()

def grade(a,blocks):
    check(a.cache and a.out and not a.out.exists(),'new_output')
    entries=score_rep.heldout(a.cache)
    dates=read(REP/'dates.json')
    rows=[];subs=[];wire=[];sessions=[]
    for b in blocks:
        folder=a.run/('p%03d'%b['pair'])
        complete=read(folder/'complete.json');pair=read(folder/'pair.json')
        check(complete['pair']==b['pair'] and complete['receipt']==hfile(folder/'pair.json'),'receipt')
        check(len(complete['measurements'])==2*len(b['ids']),'measurements')
        start,end=pair['seed'],pair['receive']
        check(start['exitedNs']<end['startedNs'] and start['appPid']!=end['appPid'] and start['pid']!=end['pid']
              and not start['installed'] and end['installed'] and end['production'] and
              start['revision']!=end['revision'],'restart')
        for part in (start,end):
            check(part['editor']=='Visual Studio Code' and part['extensionVersion']=='0.2.4' and
                  part['hostExitObserved'] and part['sidecarExitObserved'] and part['extensionActive'] and
                  part['exitCode']==0 and part['trusted'] and [r['id'] for r in part['events']]==b['ids'],'editor')
        work=sum(v['elapsedMs'] for session in (start,end) for v in session['events'])
        check(work<=complete['wallMs'],'wall')
        s=dict(**b,wallMs=complete['wallMs'],receipt=complete['receipt'],extension='0.2.4',
               version=end['version'],exitsObserved=True,distinctApps=True,productionReceive=True)
        sessions.append(s)
        for k,old,new in zip(b['ids'],start['events'],end['events'],strict=True):
            for suffix in ('.json','.seed.json'):
                f=k+suffix
                check(complete['measurements'][f]==hfile(folder/'measurements'/f),'measurements')
            r,sub,w=score_rep.evaluate(folder,b,entries[k],old,new,dates[k],(s['wallMs']-work)/len(b['ids']),True)
            r['intent']=b['intent']
            check(r['metered'] and (b['intent']!='omitted' or not r['initialExample']),'scope')
            rows.append(r);subs.append(sub);wire.append(w)
    data={k:entries[k] for k in blocks[0]['ids']}
    score_rep.export(a.out,rows,subs,wire,dict(config=read(a.run/'design.json'),sessions=sessions),data)
    summary=[]
    for b in blocks:
        sample=[r for r in rows if r['pair']==b['pair']]
        summary.append(dict(client=b['client'],intent=b['intent'],n=len(sample),
            **{k:sum(r[k] for r in sample) for k in ('passed','wrongAction','example','signature',
               'conflict','guardDeclined','tokens','clientOk','delivered')}))
    put(a.out/'summary.json',summary)
    for result in summary:print(result)
if __name__=='__main__':
    check(__debug__ and sys.flags.isolated and sys.flags.no_site and sys.dont_write_bytecode,'isolated_only')
    parser=argparse.ArgumentParser()
    for key in ('materials','guarded','host','cache','out','run'):
        parser.add_argument('--'+key,type=lambda v:Path(v).resolve(),required=key in ('materials','guarded','run'))
    group=parser.add_mutually_exclusive_group(required=True)
    for key in ('freeze','execute','grade'):group.add_argument('--'+key,action='store_true')
    args=parser.parse_args()
    with warnings.catch_warnings():
        warnings.simplefilter('ignore',SyntaxWarning)
        blocks,drivers=setup(args)
        if args.execute:run(args,blocks,drivers)
        if args.grade:grade(args,blocks)
