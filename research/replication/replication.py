"""Local prospective confirmation only. No client is started by --freeze or --check."""
import argparse,json,sys,collections
from pathlib import Path
HERE=Path(__file__).resolve().parent
CORE=HERE.parent/'independent'
sys.path[:0]=[str(HERE),str(CORE)]
import materials,acquire
from acquire import put,read,check,hfile
import rep_schedule as design
import rep_runner as runner
import statistics_rep

LOCK=HERE/'seal.json'
FILES=set(runner.FILES)|set("""
    replication.py rep_schedule.py score_rep.py statistics_rep.py test_statistics_rep.py
    DECISION.zh-CN.md PROTOCOL.zh-CN.md SELECTION.md
    source-plan.json acquisition.json old-inventory.json roster.json wording.json dates.json
    commit-bytes.json material-index.json order.json inventory.py roster.py materials.py
    verify_inputs.py restore_inputs.py review.json calibrate_guard.py preflight_desktop.py sensitivity.py cues.json
    ../ide/cases.py ../ide/recheck.py ../utility/utility_oracle.py ../independent/statistics_core.py
    ../independent/source-plan.json ../independent/roster.json ../independent/seal.json
    ../new-probes/evidence/releases.json ../new-semantic/evidence/releases.json
""".split())

def owner_check():
    inputs=acquire.inputs()
    candidates={r['repo'].split('/')[0].casefold() for r in inputs}
    previous=read(CORE/'source-plan.json')
    excluded={r['repo'].split('/')[0].casefold() for r in previous['candidates']}
    excluded.update(name.casefold() for name in previous['excluded']['owners'])
    known={}
    for family in ('new-probes','new-semantic'):
        rows=read(HERE.parent/family/'evidence'/'releases.json')['rows']
        owners={r[k]['repository'].split('/')[0].casefold()
                for r in rows for k in ('old','next') if (r.get(k) or {}).get('repository')}
        excluded.update(owners)
        known[family]=len(owners)
    catalog=materials.catalog()
    test={r['repo'].split('/')[0].casefold() for r in catalog.values()}
    check(len(test)==len(catalog) and test<=candidates and not test&excluded,'overlapping_projects')
    return dict(knownExcluded=len(excluded),knownJS=known,candidates=len(candidates),
                selected=len(test),shared=len(test&excluded),
                classes=collections.Counter(r['category'] for r in catalog.values()))

def seal():
    check(materials.HERE==HERE and acquire.HERE==HERE,'module_shadowing')
    check(hfile(HERE/'order.json')=='e26272617af8dce5eaff97af179e01c71329f43950a399bbcffd19da98ca27ff','order')
    check(hfile(HERE/'material-index.json')=='88c3b8cde6549d4207a48ffa06a1d116d112329cc3bed019e71cb9dd805a8454','fixtures')
    check(set(design.ARMS)==set(runner.ARMS)==set(statistics_rep.ARMS) and
          design.SEEDS==statistics_rep.SEEDS and design.CLIENTS==statistics_rep.CLIENTS,'statistics_factors')
    index=read(HERE/'material-index.json')
    order=read(design.ORDER)
    design.validate(order,index)
    check(set(read(HERE/'dates.json'))==set(materials.catalog()),'release_keys')
    check(len(runner.rep_desktop.LOCK)==64 and runner.rep_desktop.LOCK!=runner.desktop.LOCK,'extension_digest')
    return dict(schema='native-ide-mcp/confirmation-1',sources=owner_check(),
         arms=list(design.ARMS),clients=list(design.CLIENTS),seeds=list(design.SEEDS),hints=list(design.HINTS),
         pairs=len(order),assignments=sum(len(b['ids']) for b in order),orders=hfile(design.ORDER),
         m4=runner.m4.BASE_COMMIT,m4Dist=runner.m4.DIST_SHA256,candidate=runner.desktop.LOCK,
         guarded=runner.rep_desktop.LOCK,model=runner.MODEL,weights=runner.MODELS[runner.MODEL],
         tools={k:dict(version=m.VERSION,sha256=m.EXE_SHA256) for k,m in runner.provider.CLIENTS.items()},
         files={k:hfile(HERE/k) for k in sorted(FILES)})

def run(args):
    check(__debug__,'checks_disabled')
    design.preflight(args.materials)
    runner.rep_desktop.verify_pack(args.guarded)
    runner.desktop.verify_pack(args.pack)
    runner.m4._check_server(args.baseline)
    locked=json.loads(json.dumps(seal()))
    if args.freeze:
        check(not LOCK.exists(),'already_frozen')
        put(LOCK,locked)
    check(read(LOCK)==locked,'lock_drift')
    print('seal',hfile(LOCK),locked['sources'],locked['pairs'],locked['assignments'],flush=True)
    if args.freeze or args.check:return
    check(args.run and args.host and read(args.host)['version']=='0.40.23','host')
    check(all(v._program().is_file() for v in runner.provider.CLIENTS.values()),'client_changed')
    args.releases=HERE/'dates.json';args.plan=design.ORDER
    args.cold=True;args.last=None
    runner.execute(args)

if __name__=='__main__':
    p=argparse.ArgumentParser()
    for name in ('host','materials','pack','guarded','baseline','run'):
        p.add_argument('--'+name,type=lambda s:Path(s).resolve(),required=name not in ('run','host'))
    g=p.add_mutually_exclusive_group()
    g.add_argument('--freeze',action='store_true')
    g.add_argument('--check',action='store_true')
    run(p.parse_args())
