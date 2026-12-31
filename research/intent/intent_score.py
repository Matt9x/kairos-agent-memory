"""Post-run grading. No actor imports the directional contracts through this module."""
from __future__ import annotations
import argparse, collections, re, sys, warnings
from pathlib import Path
HERE=Path(__file__).resolve().parent
REP=HERE.parent/'replication'
sys.path[:0]=[str(HERE),str(REP),str(HERE.parent/'independent')]
import materials as m
from materials import recheck
from acquire import check,hfile,read,put,sha
import design, role_oracle, intent_run, score_rep, intent_stats
from model_io import compact

def inputs(cache=None,thin=None):
    """Accept either the original archives or independently reconstructed, pinned bytes."""
    check(bool(cache)!=bool(thin),'select_one_material_source')
    catalogs={g:m.catalog(g) for g in design.GOALS}
    data={g:{} for g in design.GOALS}
    if thin:
        check((thin/'licenses').is_dir(),'notices_required')
    for k,t in catalogs['keep'].items():
        other=catalogs['swap'][k]
        if cache:
            raw=m.validate_pair(t,other,cache)
        else:
            raw={}
            for era,phase in [('old','s1'),('new','s2')]:
                src=thin/'tasks'/k/phase/'policy.py'
                notice=thin/'licenses'/k/(era+'.txt')
                pin=m.P[t['parent']][era]
                check(hfile(src)==t[era+'Sha'] and hfile(notice)==pin['licenseSha256'],'source_mismatch')
                raw[era]=src.read_bytes()
            keep=m.make(t)
            check(score_rep.verify(m.task_for(t,True),raw['old'].decode('utf-8-sig'),keep['host']['example'],
                                   era='old')['passed'],'bad_old_argument_map')
        role_oracle.contract_check(t,other,raw['new'].decode('utf-8-sig'))
        for goal in design.GOALS:
            q=catalogs[goal][k]
            s=m.make(q)
            data[goal][k]=dict(id=k,category=q['category'],repo=t['repo'],old=s['host'],first=s['first'],
                current=s['last'],policy=raw['new'],oldDigest=t['oldSha'],brief=s['brief'],
                original=m.task_for(q,True),target=m.task_for(q),parameterList=t['newParams'],
                reference=s['target'],validPrior=True,roleChange=q['roleChange'],
                oldDestinations=q['wording']['prior'],trueDestinations=q['wording']['roles'])
    return data

def receipts(home,b):
    done=read(home/'complete.json')
    check(done['pair']==b['pair'] and hfile(home/'pair.json')==done['receipt'],'pair_receipt')
    check(set(done['measurements'])=={key+tail for key in b['ids'] for tail in ('.seed.json','.json')},
          'file_roster')
    for file,digest in done['measurements'].items():
        check(re.fullmatch(r'k[0-9a-f]{10}(?:\.seed)?\.json',file) and
              hfile(home/'measurements'/file)==digest,'changed_measurement')
    pair=read(home/'pair.json')
    a,z=pair['seed'],pair['receive']
    for record,phase,production in [(a,'seed',False),(z,'receive',True)]:
        check(record['phase']==phase and record['production'] is production and
            record['installed'] is production and record['extensionVersion']=='0.2.4' and
            record['editor']=='Visual Studio Code' and record['exitCode']==0 and record['trusted'] and
            record['hostExitObserved'] and record['extensionActive'] and
            [v['id'] for v in record['events']]==b['ids'],'editor_identity')
        if record.get('sidecarPid') is not None:check(record['sidecarExitObserved'] is True,'sidecar')
    check(a['appPid']!=z['appPid'] and a['pid']!=z['pid'] and a['exitedNs']<z['startedNs']
          and a['hostStart']<z['hostStart'] and a['revision']!=z['revision'],'restart')
    spend=sum(e['elapsedMs'] for phase in (a,z) for e in phase['events'])
    overhead=done['wallMs']-spend
    check(overhead>=0,'negative_overhead')
    session=dict(**b,registrations=sum(e['registered'] for e in a['events']),cases=len(b['ids']),
             editor=a['editor'],version=a['version'],extension=z['extensionVersion'],node=a['node'],
             distinctApps=True,distinctExtensionHosts=True,changedGitCommit=True,exitsObserved=True,
             productionReceive=True,seedMs=a['appSessionMs'],receiveMs=z['appSessionMs'],
             registrationSetupMs=a.get('configureMs',0),gapMs=round((z['startedNs']-a['exitedNs'])/1e6,3),
             receipt=done['receipt'],overheadMs=round(overhead,3),wallMs=done['wallMs'])
    return a,z,session

def evaluate(home,b,entry,old,new,dates,overhead):
    role=design.physical(b)
    row,sub,wire=score_rep.evaluate(home,role,entry,old,new,dates,overhead,True)
    key=entry['id']
    check(old.get('apiIntent') is None,'early_intent')
    intended=b['requestedIntent'] if row['registration'] in ('stored','current_only') else None
    check(new.get('apiIntent')==intended,'actual_option')
    check(not (b['requestedIntent']=='adapt' and row['initialExample']),'adapt_disclosure')
    check(row['category']=='repeat' and row['roleChange'] is False and
          not (row['staleAction'] or row['staleProposal'] or row['staleExposure']),'wrong_category')
    actor=read(home/'actors'/key/'result.json')
    proposed=actor['proposal'] or {}
    attempt=(entry['old']['example'] if row['adopted'] is True else
             proposed.get('code','').strip() if row['operation']=='write' else '')
    prior=role_oracle.original_route(entry,attempt)
    canonical=None
    if row['applied'] or row['guardDeclined']:
        check(recheck.destinations(attempt,entry['brief']['variables'],entry['parameterList']) is not None,'proposal')
        check((recheck.destinations(attempt,entry['brief']['variables'],entry['parameterList'])==
               entry['oldDestinations'])==prior,'different_binding_judgments')
        ending,=[e for e in wire['events'] if e['name']=='lab_finish' and not e['decision']]
        argument='' if row['operation']=='reuse' else attempt
        canonical=ending['argumentDigest']==sha(compact(['lab_finish',row['operation'],argument,None]))
    row.update(arm=b['arm'],goal=b['goal'],physicalArm=role['arm'],requestedIntent=b['requestedIntent'],
           apiIntent=new.get('apiIntent'),priorRolesProposed=prior,priorRolesSaved=row['applied'] and prior)
    wire.update(physicalArm=role['arm'],goal=b['goal'],apiIntent=row['apiIntent'],finishCanonical=canonical)
    return row,sub,wire

def grade(args):
    plan,locked=intent_run.check_lock()
    check(not args.out.exists() and __debug__,'new_grading_folder')
    check(all((args.run/('p%03d'%b['pair'])/'complete.json').is_file() for b in plan),'incomplete_census')
    config=read(args.run/'design.json')
    check(config==dict(**intent_run.identity(),lock=hfile(intent_run.LOCK),cold=True,ollama='0.40.23'),
          'configuration')
    tasks=inputs(args.archives,args.thin)
    dates=read(intent_run.DATES)
    rows=[];subs=[];wire=[];sessions=[]
    for b in plan:
        folder=args.run/('p%03d'%b['pair'])
        a,z,session=receipts(folder,b)
        sessions.append(session)
        for key,before,after in zip(b['ids'],a['events'],z['events'],strict=True):
            row,sub,proof=evaluate(folder,b,tasks[b['goal']][key],before,after,
                    dates[key],session['overheadMs']/len(b['ids']))
            rows.append(row);subs.append(sub);wire.append(proof)
    check(len(rows)==locked['assignments'],'missing_slot')
    contracts={g:{k:score_rep.contract(record) for k,record in table.items()} for g,table in tasks.items()}
    args.out.mkdir(parents=True)
    for name,items in [('rows',rows),('submissions',subs),('wire',wire)]:
        score_rep.write_rows(args.out/(name+'.jsonl'),items)
    put(args.out/'contracts.json',contracts)
    put(args.out/'sessions.json',dict(config=config,sessions=sessions))
    # Preserve the complete observations even if a missing measurement blocks inference.
    if any(not row['metered'] for row in rows):
        put(args.out/'incomplete.json',dict(reason='unknown_usage',unmetered=sum(not r['metered'] for r in rows),
            measuredTokens=sum(r['tokens'] for r in rows),decision='hold'))
    intent_stats.validate(rows)
    print('Verified',len(rows),'intent decisions,',len(sessions),'restart pairs')

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('--run',type=Path,required=True);p.add_argument('--out',type=Path,required=True)
    choice=p.add_mutually_exclusive_group(required=True)
    choice.add_argument('--archives',type=Path);choice.add_argument('--thin',type=Path)
    with warnings.catch_warnings():
        warnings.simplefilter('ignore',SyntaxWarning)
        grade(p.parse_args())
