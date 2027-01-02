"""Fix the old-release samples, conservative exclusions and named variable roles."""
from pathlib import Path
import argparse,sys, itertools
sys.path.insert(0,str(Path(__file__).resolve().parent))
from inventory import HERE,read,put,sha,hfile,rank,check,PROJECTS

SHORT='7c3ab2362fa59812610550ff17da0be49fe238f089708b66d7e940881ba44823'
CHOICES={
    9:(1,'exclude a bin diagnostic script'),
    14:(1,'avoid direct filesystem read in the first task, use block parser'),
    15:(1,'exclude release tool'),
    33:(None,'vendored modules and application configuration writers'),
    37:(1,'exclude remote filesystem operations'),
    44:(1,'exclude personal configuration copier'),
    67:(2,'exclude generated versioneer scripts'),
    68:(None,'remote geocoding'),
    81:(3,'avoid email, database and remote log sinks'),
    94:(2,'avoid persistent collection constructors, prefer peek'),
    105:(None,'external process conversion tool'),
}
def selected(shortlist,parallel_owners):
    check(hfile(shortlist)==SHORT,'changed_shortlist')
    seen=set()
    skip=[]
    groups={k:[] for k in ['repeat','migration','transfer']}
    for item in read(shortlist):
        n=item['index']
        owner=item['repo'].split('/')[0].lower()
        if owner in parallel_owners or owner in seen:
            skip.append(dict(index=n,why='duplicate_owner'))
            continue
        if not item['choices']:
            skip.append(dict(index=n,why='no_verified_pair'))
            continue
        which,why=CHOICES.get(n,(0,None))
        if why:skip.append(dict(index=n,why=why,chosenIndex=which))
        if which is None:continue
        r=item['choices'][which]
        seen.add(owner)
        key='k'+rank('task',r['repo'],r['oldPath'],r['symbol'])[:10]
        groups[r['category']].append({**r,'id':key})
    for k in groups:groups[k].sort(key=lambda r:rank('owner',r['repo'].lower()))
    pairs=groups['migration']+[item for duo in itertools.zip_longest(groups['repeat'],groups['transfer']) for item in duo if item]
    for r in pairs[64:]:skip.append(dict(index=r['parent'],why='cap_reserve'))
    chosen=sorted(pairs[:64],key=lambda t:t['parent'])
    return dict(selected=chosen,skips=skip,lock=SHORT,crossOwners=sorted(parallel_owners))

if __name__=='__main__':
    p=argparse.ArgumentParser()
    for k in ['shortlist','cross','out']:p.add_argument('--'+k,type=Path,required=True)
    args=p.parse_args()
    js=read(args.cross)['rows']
    owners={((r.get('old') or {}).get('repository') or '').split('/')[0].lower() for r in js}-{''}
    final=selected(args.shortlist,owners)
    put(args.out,final)
    from collections import Counter
    print(Counter(r['category'] for r in final['selected']),hfile(args.out))
