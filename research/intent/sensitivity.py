"""Secondary predeclared interpretation checks; never replace the complete study."""
from pathlib import Path
import sys,argparse,collections
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
from acquire import read,check,put
import intent_stats as stats
from paired_tasks import blocked

def distribution(rows,removed):
    # The full table has already passed validation. Keep every cell for each retained owner.
    groups=collections.defaultdict(list)
    n=0
    for r in rows:
        if r['id'] in removed:continue
        n+=1
        entry=dict(r,guardRejectedCorrect=r['guardDeclined'] and not r['proposalWrong'],
                   guardRejectedWrong=r['guardDeclined'] and r['proposalWrong'],explicitReuse=r['adopted'] is True,
                   elapsedUs=round(1000*r['elapsedMs']))
        for client in (r['client'],'all'):
            groups[client,r['hint'],r['arm'],r['goal']].append(entry)
    names=sorted({r['repo'] for r in rows if r['id'] not in removed},key=str.casefold)
    check(n==96*len(names) and len(groups)==72,'incomplete_slice')
    report,effects=stats.contrasts(groups,names)
    refusals=[dict(client=c,hint=h,arm=a,goal=g,**blocked(group))
              for (c,h,a,g),group in sorted(groups.items()) if a in ('choice','guarded')]
    return dict(owners=len(names),attempts=n,retained='full matrix per included owner',refusals=refusals,
       interactions=effects,comparisons=[c for c in report if c['left']['arm'] in ('choice','guarded')
                                       and c['right']['arm'] in ('guarded','current')])

def analyze(rows):
    rows=stats.validate(rows)
    source={r['id']:r['parent'] for r in stats.roster()}
    forms=read(HERE/'reconstruction.json')['panels']
    unknown={r['id'] for f in forms.values() for r in f['details'] if r['label']!='matched'}
    check({source[k] for k in unknown}=={81,159},'predeclared_exclusions')
    return {key:dict(excluded=cases,**distribution(rows,{k for k,n in source.items() if n in cases}))
            for key,cases in [('remove81',[81]),('unambiguous',[81,159])]}

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('folder',type=Path);p.add_argument('output',type=Path)
    args=p.parse_args()
    check(not args.output.exists(),'output_exists')
    put(args.output,analyze(stats.core.read_jsonl(args.folder/'rows.jsonl')))
    print('Paired sensitivity checks for 15 and 14 owners')
