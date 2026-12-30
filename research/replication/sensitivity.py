"""Predeclared descriptive checks. The primary decision always uses all locked owners."""
from collections import Counter
from pathlib import Path
import argparse,sys,re,json
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import materials as m
from acquire import check,put,read
import statistics_rep as stats
from materials import recheck

def labels():
    tags={}
    for k,t in m.catalog().items():
        roles=t['wording']['roles']
        order=[roles[x] for x,_,_ in t['newParams'] if x in roles]
        declared=m.variables(t,roles)
        mentions=[x for x in re.findall(r'[A-Za-z_]\w*',t['wording']['request']) if x in order]
        check(sorted(mentions)==sorted(order)==sorted(declared),'repeated_or_missing_input')
        def shortcut(names):
            actual=recheck.destinations('api('+', '.join(names)+')',declared,t['newParams'])
            return 'correct' if actual==roles else 'wrong' if actual is not None else 'unbound'
        old=t['wording']['prior']
        old_bind=recheck.destinations(m.make(t)['host']['example'],list(old.values()),t['newParams'])
        tags[k]=dict(parent=t['parent'],wordOrderMatches=order==mentions,
            mentionOrder=shortcut(mentions),inputList=shortcut(declared),sameShape=len(order)==len(t['newParams']),
            comparison='unbound' if old_bind is None else 'rerouted' if old!=old_bind else 'compatible',
            interpretationCaution=t['parent'] in (84,101,112))
    check(sorted(t['parent'] for t in tags.values() if not t['wordOrderMatches'])==[5,26,66,68,98,101,102],'cue_split')
    check(Counter(t['comparison'] for t in tags.values())==dict(compatible=22,unbound=5,rerouted=5),'binding_split')
    return tags

def comparison(data,tags):
    data=stats.validate(data)
    panels={}
    for group,include in [
        ('aligned',lambda t:t['wordOrderMatches']),('other_order',lambda t:not t['wordOrderMatches']),
        ('caution_removed',lambda t:not t['interpretationCaution']),
        ('unbound',lambda t:t['comparison']=='unbound'),('rerouted',lambda t:t['comparison']=='rerouted')]:
        chosen=[r for r in data if include(tags[r['id']])]
        index={r['repo']:r['id'] for r in chosen}
        repos=sorted(index,key=str.casefold)
        groups=stats.core._groups(chosen)
        contrasts=stats.comparisons(groups,repos,[index[r] for r in repos])
        panels[group]=dict(owners=len(repos),n=len(chosen),
            comparisons=[{k:v for k,v in c.items() if k!='leaveOneOwnerOut'} for c in contrasts
                if c['kind']=='arm' and c['client'] in stats.CLIENTS and not c['left']['hint']])
    return dict(scope='descriptive only; no task removed from the decision',panels=panels)

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('--freeze',action='store_true')
    p.add_argument('--graded',type=Path);p.add_argument('--out',type=Path)
    a=p.parse_args()
    tags=labels()
    if a.freeze:put(HERE/'cues.json',tags)
    check(tags==read(HERE/'cues.json'),'input_drift')
    print('Prior shortcuts',*[Counter(t[k] for t in tags.values()) for k in ('wordOrderMatches','mentionOrder','inputList')])
    if a.graded:
        check(a.out and not a.freeze and not a.out.exists(),'new_results')
        put(a.out,comparison(stats.core.read_jsonl(a.graded/'rows.jsonl'),tags))
