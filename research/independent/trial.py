"""Immutable runner for the two-client holdout. Only generated folders can be staged."""
import argparse, collections, sys
from pathlib import Path
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import runner,schedule,materials
from acquire import read,hfile,put,check
SEAL=HERE/'seal.json'
FILES=set(runner.FILES)|set('''
    trial.py schedule.py materials.py inventory.py score.py qualification.py statistics_core.py
    calibrate.py planning.json roster.json roster.py source-plan.json acquisition.json order.json
    dates.json material-index.json commit-bytes.json wording.json old-inventory.json
    PROTOCOL.md SAMPLING.md SELECTION.md
    ../ide/recheck.py ../utility/utility_oracle.py ../ide/cases.py
    behavior/PLAN.md behavior/versions.json behavior/runtime.py
    behavior/probes_misc.py behavior/probes_text.py behavior/probes_data.py
'''.split())

def independence():
    from itertools import combinations
    root=HERE.parent
    base=read(HERE/'source-plan.json')['excluded']
    groups={'history':set(base['owners'])}
    for group in ('new-probes','new-semantic'):
        info=read(root/group/'evidence/releases.json')
        groups[group]={r[k]['repository'].split('/')[0].lower() for r in info['rows']
                    if not r.get('excluded') for k in ('old','next')}
    groups['native']={r['repo'].split('/')[0].lower() for r in materials.catalog().values()}
    overlap={a+'--'+b:len(groups[a]&groups[b]) for a,b in combinations(groups,2)}
    check(not any(overlap.values()),'cross_owner')
    return dict(counts={k:len(v) for k,v in groups.items()},overlap=overlap)

def seal():
    data=read(HERE/'planning.json')
    check(data['developmentRows']==96 and data['setupFailures']==0 and
          not set(data['ids'])&set(materials.catalog()),'pilot')
    plan=read(schedule.ORDER); schedule.validate(plan)
    check(hfile(schedule.ORDER)=='bf675272244723c7b2fcb4cfbab457efa7afc5195d6754fca7ff6345843e200a','order')
    return dict(schema='native-ide-mcp/v1',model=runner.MODEL,
        files={k:hfile(HERE/k) for k in sorted(FILES)},sources=independence(),
        m4=runner.m4.BASE_COMMIT,vsix=runner.desktop.LOCK,
        tools={k:dict(version=v.VERSION,sha256=v.EXE_SHA256) for k,v in runner.provider.CLIENTS.items()})

def run(args):
    check(__debug__,'checks_must_run')
    index=schedule.preflight(args.materials)
    check(schedule.allocation(index)==read(schedule.ORDER),'allocation_drift')
    data=seal()
    if args.freeze:
        put(SEAL,data)
        print('locked',hfile(SEAL),'owner groups',data['sources'])
        return
    check(read(SEAL)==data,'seal_changed')
    args.releases=HERE/'dates.json'
    args.plan=schedule.ORDER
    args.cold=True
    check(all(v._program().is_file() for v in runner.provider.CLIENTS.values()),'client_build')
    check(read(args.host)['version']=='0.40.23','model_server')
    runner.execute(args)

if __name__=='__main__':
    ap=argparse.ArgumentParser()
    for name in ('materials','host','baseline','pack','run'):
        ap.add_argument('--'+name,type=lambda x:Path(x).resolve(),required=name=='materials')
    ap.add_argument('--last',type=int)
    ap.add_argument('--freeze',action='store_true')
    run(ap.parse_args())
