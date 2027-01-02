"""Six-arm launch only. No task grading or inference from the reference labels."""
from __future__ import annotations
import argparse, json, os, sys, warnings
from pathlib import Path
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
from acquire import check,hfile,read,put,sha,encode
import design
import api_driver as desktop
engine=desktop.runner
LOCK=HERE/'seal.json'
PLAN=HERE/'order.json'
FIXTURES=HERE/'fixtures.json'
DATES=HERE/'dates.json'
IDENTITY=('extension','version','model','weights','m4','m4Dist','drivers','allocation','materials','releases')

def identity():
    return dict(extension=desktop.VSIX,version=desktop.VERSION,
        model=engine.MODEL,weights=engine.MODELS[engine.MODEL],
        m4=engine.m4.BASE_COMMIT,m4Dist=engine.m4.DIST_SHA256,drivers=desktop.commitments(),
        allocation=hfile(PLAN),materials=hfile(FIXTURES),releases=hfile(DATES))

def check_lock():
    locked=read(LOCK)
    check(locked['schema']=='kairos-intent-lock/1' and identity()=={k:locked[k] for k in IDENTITY},'identity')
    for file,digest in locked['files'].items():
        path=(HERE/file).resolve(strict=True)
        check(path.is_relative_to(desktop.ROOT) and hfile(path)==digest,'code_or_data_drift')
    index=read(FIXTURES)
    blocks=read(PLAN)
    design.validate(blocks,index)
    check(len(index)==locked['owners'] and len(blocks)==locked['pairs'] and
          sum(len(b['ids']) for b in blocks)==locked['assignments']==len(index)*96,'enrollment')
    return blocks,locked

def check_materials(root,keys=None,goal=None):
    index=read(FIXTURES)
    for key in keys or index:
        pins=index[key]
        for g in ([goal] if goal else design.GOALS):
            for leaf,expected in pins[g].items():
                path=root/g/key/leaf
                check(not path.is_symlink() and path.resolve(strict=True)==path
                      and path.is_file() and hfile(path)==expected,'fixture_changed')
        check(pins['keep'].keys()==pins['swap'].keys() and
              [k for k in pins['keep'] if pins['keep'][k]!=pins['swap'][k]]==['s2.json'],
              'unmatched_inputs')

def prepare(args):
    check(__debug__ and sys.flags.isolated and sys.flags.no_site and sys.flags.dont_write_bytecode,
          'isolated_run_required')
    blocks,fixed=check_lock()
    check_materials(args.assets)
    desktop.stage(args.assets/'driver',False)
    for intent in (None,*desktop.MODES):
        with desktop.host(args.assets/'driver',intent) as host:
            host.verify_pack(args.pack)
    engine.m4._check_server(args.baseline)
    check(fixed['tools']=={k:dict(version=v.VERSION,sha256=v.EXE_SHA256)
                              for k,v in engine.provider.CLIENTS.items()},'cli_pins')
    print('Locked',hfile(LOCK),'owners',fixed['owners'],'pairs',len(blocks),
          'assignments',fixed['assignments'],flush=True)
    return blocks,fixed

def execute(args):
    blocks,fixed=prepare(args)
    check(all(m._program().is_file() for m in engine.provider.CLIENTS.values()),'client_build')
    if args.host:
        host=read(args.host)
        check(host['version']=='0.40.23' and host['disabled'] is True and host['cloudOffMessage'] is True
              and host['models']==engine.MODELS and os.name=='nt','host')
    if args.check_only:return
    check(args.run and args.host,'host_and_working_directory')
    args.guarded=args.pack
    args.releases=DATES
    args.cold=True
    config={**identity(), 'lock':hfile(LOCK),'cold':True,'ollama':'0.40.23'}
    check(not args.run.is_relative_to(args.assets) and not args.assets.is_relative_to(args.run)
          and not args.run.is_relative_to(desktop.ROOT),'output_isolation')
    if args.run.exists():check(read(args.run/'design.json')==config,'different_experiment')
    else:
        args.run.mkdir(parents=True)
        put(args.run/'design.json',config)
    instance=engine.Engine(args.host,engine.MODEL)
    try:
        for b in blocks:
            if (args.run/'pause').exists():break
            home=args.run/('p%03d'%b['pair'])
            if (home/'complete.json').is_file():
                receipt=read(home/'complete.json')
                check(receipt['pair']==b['pair'] and receipt['receipt']==hfile(home/'pair.json'),'changed_receipt')
                expected={k+suffix for k in b['ids'] for suffix in ('.seed.json','.json')}
                check(set(receipt['measurements'])==expected and all(
                      hfile(home/'measurements'/name)==digest for name,digest in receipt['measurements'].items()),
                      'changed_prior_measurements')
                continue
            check(not home.exists(),'interrupted_unit_preserved')
            check(hfile(LOCK)==config['lock'] and all(hfile(HERE/f)==v for f,v in fixed['files'].items()),
                  'locked_plan_changed')
            check_materials(args.assets,b['ids'],b['goal'])
            args.materials=args.assets/b['goal']
            desktop.run_pair(args,b,instance,args.assets/'driver')
    finally:instance.unload()

if __name__=='__main__':
    p=argparse.ArgumentParser()
    for key in ('host','assets','pack','baseline','run'):
        p.add_argument('--'+key,type=lambda s:Path(s).resolve(),required=key not in ('host','run'))
    p.add_argument('--check-only',action='store_true')
    execute(p.parse_args())
