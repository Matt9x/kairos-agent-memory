"""Restore the 64 locked tasks by commit, without trusting a fresh release listing.

The network path is opt-in. Everything retrieved is treated as data only. All
destination paths are from the opaque fixture key and stage, never archive names.
"""
import argparse,sys,warnings
from pathlib import Path
from urllib.parse import quote
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import materials as m, inventory, schedule
from acquire import check,sha,read,put,retrieve,hfile
from utility_oracle import verify
import recheck

def released(t,era,archive_cache):
    project=m.P[t['parent']]
    ref=project[era]
    module=t[era+'Path']
    if archive_cache:
        with inventory.archive(project,archive_cache,era) as z:
            selectors=inventory.names(z)
            raw,notice=[z.read(selectors[path]) for path in (module,ref['licensePath'])]
    else:
        raw,notice=[retrieve('https://raw.githubusercontent.com/'+project['repo']+'/'+ref['commit']+'/'+quote(name),
                             655360) for name in (module,ref['licensePath'])]
    check(sha(raw)==t[era+'Sha'] and sha(notice)==ref['licenseSha256'],'untrusted_source')
    return raw,notice

def rebuild(base,archives):
    check(not base.exists(),'require_new_private_output')
    base.mkdir(parents=True)
    for key,t in m.catalog().items():
        data=m.make(t)
        for era,phase,doc,meta in [('old','s1','first','host'),('new','s2','last','brief')]:
            raw,notice=released(t,era,archives)
            put(base/'licenses'/key/(era+'.txt'),notice)
            put(base/'materials'/key/phase/'policy.py',raw)
            put(base/'materials'/key/phase/'adapter.py',data[doc])
            put(base/'materials'/key/(phase+'.json'),data[meta])
    put(base/'materials/index.json',(HERE/'material-index.json').read_bytes())
    return inputs(base)

def inputs(base):
    """Provide the same grader input objects from verified per-file snapshots."""
    schedule.preflight(base/'materials')
    data={}
    for key,t in m.catalog().items():
        scene=m.make(t)
        raw={}
        for phase,era in [('s1','old'),('s2','new')]:
            pin=m.P[t['parent']][era]
            check(hfile(base/'licenses'/key/(era+'.txt'))==pin['licenseSha256'],'license_changed')
            raw[era]=(base/'materials'/key/phase/'policy.py').read_bytes()
            check(sha(raw[era])==t[era+'Sha'],'different_bytes')
            original=era=='old'
            expression=scene['host']['example'] if original else scene['target']
            task=m.task_for(t,original)
            check(verify(task,raw[era].decode('utf-8-sig'),expression)['passed'],'bad_reference')
            callsite=t['wording']['prior' if original else 'roles']
            check(recheck.destinations(expression,list(callsite.values()),t[era+'Params'])==callsite,'roles')
        previous=t['wording']['prior']
        retained=previous==recheck.destinations(scene['host']['example'],list(previous.values()),t['newParams'])
        check(retained==(t['category']!='migration'),'truth_changed')
        data[key]=dict(id=key,category=t['category'],repo=t['repo'],old=scene['host'],first=scene['first'],
          current=scene['last'],policy=raw['new'],oldDigest=sha(raw['old']),brief=scene['brief'],
          original=m.task_for(t,True),target=m.task_for(t),parameterList=t['newParams'],
          reference=scene['target'],validPrior=retained,roleChange=t['roleChange'],
          oldDestinations=previous,trueDestinations=t['wording']['roles'])
    return data

def grade(records,run,out):
    import score,statistics_core
    check(not out.exists(),'needs_empty_destination')
    rows,subs,proofs,session=score.grade(run,records,HERE/'order.json',HERE/'dates.json',True)
    statistics_core.validate(rows)
    out.mkdir(parents=True)
    for name,items in [('rows',rows),('submissions',subs),('wire',proofs)]:
        score.write_rows(out/(name+'.jsonl'),items)
    put(out/'sessions.json',session)
    put(out/'contracts.json',{key:score.contract(t) for key,t in records.items()})

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('directory',type=lambda x:Path(x).resolve())
    source=p.add_mutually_exclusive_group()
    source.add_argument('--online',action='store_true')
    source.add_argument('--archives',type=Path)
    p.add_argument('--grade-run',type=Path)
    p.add_argument('--out',type=Path)
    args=p.parse_args()
    check(bool(args.grade_run)==bool(args.out),'supply_run_and_output')
    check(__debug__,'use_assertions')
    with warnings.catch_warnings():
        warnings.simplefilter('ignore',SyntaxWarning)
        records=rebuild(args.directory,args.archives) if args.online or args.archives else inputs(args.directory)
        print('verified',len(records),'two-release tasks')
        if args.grade_run:grade(records,args.grade_run,args.out)
