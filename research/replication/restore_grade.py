"""Regrade from a second, digest-checked copy of the module bytes and notices."""
import argparse,sys,warnings
from pathlib import Path
HERE=Path(__file__).resolve().parent
sys.path[:0]=[str(HERE),str(HERE.parent/'independent')]
import materials,score_rep,replication,rep_schedule,statistics_rep
from acquire import hfile,check,read
from utility_oracle import verify
from materials import recheck

def rebuilt(base):
    rep_schedule.preflight(base/'tasks')
    result={}
    for key,t in materials.catalog().items():
        info=materials.make(t)
        sources={}
        for era,phase,roles in [('old','s1','prior'),('new','s2','roles')]:
            pin=materials.P[t['parent']][era]
            check(hfile(base/'licenses'/key/(era+'.txt'))==pin['licenseSha256'],'license_digest')
            src=base/'tasks'/key/phase/'policy.py'
            check(hfile(src)==t[era+'Sha'],'source_digest')
            sources[era]=src.read_bytes()
            label=t['wording'][roles]
            expression=info['host']['example'] if era=='old' else info['target']
            check(recheck.destinations(expression,list(label.values()),t[era+'Params'])==label,'reference_roles')
            check(verify(materials.task_for(t,era=='old'),sources[era].decode('utf-8-sig'),expression)['passed'],
                  'reference_check')
        old_roles=t['wording']['prior']
        same=recheck.destinations(info['host']['example'],list(old_roles.values()),t['newParams'])==old_roles
        check(same==(t['category']!='migration'),'old_example_class')
        result[key]=dict(id=key,category=t['category'],repo=t['repo'],old=info['host'],first=info['first'],
            current=info['last'],policy=sources['new'],oldDigest=t['oldSha'],brief=info['brief'],
            original=materials.task_for(t,True),target=materials.task_for(t),parameterList=t['newParams'],
            reference=info['target'],validPrior=same,roleChange=t['roleChange'],
            oldDestinations=old_roles,trueDestinations=t['wording']['roles'])
    return result

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('--base',type=Path,required=True)
    p.add_argument('--run',type=Path);p.add_argument('--out',type=Path)
    args=p.parse_args()
    check(bool(args.run)==bool(args.out) and __debug__,'paired_arguments')
    with warnings.catch_warnings():
        warnings.simplefilter('ignore',SyntaxWarning)
        subjects=rebuilt(args.base)
        print('Restored',len(subjects),'owners')
        if args.run:
            check(replication.seal()==read(HERE/'seal.json'),'study_change')
            rows,subs,wire,sessions=score_rep.grade(args.run,subjects,HERE/'order.json',HERE/'dates.json',True)
            statistics_rep.validate(rows)
            score_rep.export(args.out,rows,subs,wire,sessions,subjects)
