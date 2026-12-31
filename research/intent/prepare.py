"""Build private matched tasks and seal the complete census before measuring it."""
import argparse, collections, json, sys, warnings
from pathlib import Path
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import materials as m
from acquire import check,read,sha,hfile,put,encode
import design,verify_inputs,role_oracle,intent_run,intent_stats,api_driver
smoke=api_driver.private_module(HERE/'smoke.py','intent_preflight')
ROOT=HERE.parents[1]

def package_members():
    explicit=set(('''
    PROTOCOL.zh-CN.md SELECTION.zh-CN.md STATISTICS.zh-CN.md RECONSTRUCTION.zh-CN.md
    check_lock.py checkpoint.json source-plan.json old-inventory.json acquisition.json roster.json review.json
    definitions.json switched.json wording.json material-index.json commit-bytes.json
    dates.json reconstruction.json fixtures.json order.json
    acquire.py inventory.py roster.py materials.py verify_inputs.py restore_inputs.py blind.py
    api_driver.py design.py intent_run.py role_oracle.py prepare.py intent_score.py intent_stats.py
    verify_intent.py sensitivity.py paired_tasks.py smoke.py test_direction.py test_verify_intent.py
    test_inputs.py test_intent_stats.py test_paired.py roadmap_table.py
    ../independent/qualification.py ../independent/schedule.py ../independent/trial.py
    ../replication/replication.py ../replication/rep_schedule.py
    ../independent/score.py ../independent/statistics_core.py ../independent/verify_evidence.py
    ../replication/score_rep.py ../replication/rep_desktop.py ../replication/rep_runner.py
    ../replication/guarded.cjs ../replication/verify_rep.py ../replication/statistics_rep.py
    ../ide/recheck.py ../ide/cases.py ../utility/utility_oracle.py ../guard-replay/upgrade024.py
    ''').split())
    explicit.update('../../'+k for k in m.acquire.PLAN['excluded']['inputSha256'])
    explicit.update('../independent/'+k for k in api_driver.runner.original.FILES)
    explicit.update('../'+k for k in api_driver.upgrade024.PINS)
    return {file:hfile(HERE/file) for file in sorted(explicit)}

def check_identity():
    check(m.HERE==HERE and tuple(intent_stats.ARMS)==design.ARMS and tuple(intent_stats.SEEDS)==design.SEEDS
          and intent_stats.GOALS==design.GOALS and intent_stats.CLIENTS==design.CLIENTS and
          intent_stats.HINTS==design.HINTS,'incompatible_modules')
    slots=read(HERE/'roster.json')['selected']
    previous=set(read(HERE/'source-plan.json')['excluded']['owners'])
    selected={t['repo'].split('/')[0].casefold() for t in slots}
    check(len(previous)==740 and not previous&selected and len(slots)==len(selected)==16,'owner_overlap')
    blind=read(HERE/'reconstruction.json')
    check(blind['humanCount']==0 and set(blind['panels'])=={'signature','definition'},'panel_status')
    for panel in blind['panels'].values():
        check(len(panel['details'])==2*len(slots) and
              {(item['id'],item['goal']) for item in panel['details']}==
              {(t['id'],goal) for t in slots for goal in design.GOALS},'panel_coverage')
    return [t['id'] for t in slots]

def fixtures(archives,dest):
    check(not dest.is_relative_to(ROOT),'no_sources_in_project')
    index={}
    pairs={g:m.catalog(g) for g in design.GOALS}
    for k,t in pairs['keep'].items():
        other=pairs['swap'][k]
        payload=m.validate_pair(t,other,archives)
        role_oracle.contract_check(t,other,payload['new'].decode('utf-8-sig'))
        index[k]={}
        for goal in design.GOALS:
            case=m.make(pairs[goal][k])
            fields={'s1.json':encode(case['host']),'s2.json':encode(case['brief']),
                    's1/adapter.py':case['first'],'s2/adapter.py':case['last'],
                    's1/policy.py':payload['old'],'s2/policy.py':payload['new']}
            index[k][goal]={leaf:sha(b) for leaf,b in fields.items()}
            for leaf,b in fields.items():put(dest/goal/k/leaf,b)
    return index

def check_smoke(report):
    check(report['extension']==api_driver.VSIX and report['drivers']==api_driver.commitments() and
          report['defaultDriver']==sha(smoke.omitted_bytes()) and
          report['outcomes']=={'control':[True,True],'auto':[True,False],
                               'repeat':[True,False],'adapt':[True,True],'omitted':[True,True]},'preflight')
    check(set(report['receipts'])==set(report['outcomes']),'mode_receipts')
    check(all(type(mark) is bool for outcomes in report['outcomes'].values() for mark in outcomes),'invalid_result')
    seen=set()
    for mode,obs in report['receipts'].items():
        check(obs['pair'] not in seen and len(obs['pair'])==64 and all(t in '0123456789abcdef' for t in obs['pair']),
              'control_duplicated')
        seen.add(obs['pair'])
        check(obs['production'] is True and obs['distinctApps'] is True and obs['distinctHosts'] is True and
              obs['intent']==[mode if mode in api_driver.MODES else None]*2 and
              (mode=='control' or obs['status']==['current' if mode in ('adapt','omitted') else 'eligible']*2),
              'mode_control')

def main(args):
    check(__debug__ and sys.flags.isolated and sys.flags.no_site and sys.flags.dont_write_bytecode,'isolate')
    ids=check_identity()
    role_oracle.controls()
    check(verify_inputs.audit(fixtures=args.tasks)['owners']==len(ids),'fixture_cache')
    assignments=design.allocation(ids)
    design.validate(assignments,ids)
    if args.build:
        check(not intent_run.LOCK.exists() and not args.assets.exists(),'new_inputs_required')
        check(bool(args.archives),'need_archives')
        prepared=fixtures(args.archives,args.assets)
        api_driver.stage(args.assets/'driver',True)
        put(intent_run.FIXTURES,prepared)
        put(intent_run.PLAN,assignments)
    check(read(intent_run.PLAN)==assignments,'ordered_ids')
    intent_run.check_materials(args.assets)
    for k in ids:
        for leaf in read(intent_run.FIXTURES)[k]['keep']:
            check(hfile(args.assets/'keep'/k/leaf)==hfile(args.tasks/k/leaf),'mismatched_template')
    api_driver.stage(args.assets/'driver',False)
    print('Matched',len(ids),'owners',len(assignments),'restart pairs',sum(len(x['ids']) for x in assignments),'attempts')
    if args.freeze:
        check(not intent_run.LOCK.exists(),'already_locked')
        report=read(args.smoke)
        check_smoke(report)
        put(HERE/'smoke.json',report)
        lock=dict(schema='kairos-intent-lock/1',**intent_run.identity(),
          owners=len(ids),assignments=len(ids)*96,pairs=len(assignments),
          files={**package_members(),'smoke.json':hfile(HERE/'smoke.json')},
          tools={k:dict(version=v.VERSION,sha256=v.EXE_SHA256) for k,v in api_driver.runner.provider.CLIENTS.items()})
        put(intent_run.LOCK,lock)
        intent_run.check_lock()
        print('Fixed before execution',hfile(intent_run.LOCK))

if __name__=='__main__':
    p=argparse.ArgumentParser()
    for k in ('tasks','archives','assets','smoke'):
        p.add_argument('--'+k,type=lambda x:Path(x).resolve(),required=k in ('assets','tasks'))
    action=p.add_mutually_exclusive_group()
    action.add_argument('--build',action='store_true')
    action.add_argument('--freeze',action='store_true')
    with warnings.catch_warnings():
        warnings.simplefilter('ignore',SyntaxWarning)
        main(p.parse_args())
