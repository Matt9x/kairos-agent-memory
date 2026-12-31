"""Post-hoc delivery path accounting on two *separate* cohorts."""
from pathlib import Path
import argparse,collections,json,sys
HERE=Path(__file__).resolve().parent
sys.path[:0]=[str(HERE),str(HERE.parent/'independent')]
from acquire import read,check,put
import statistics_rep as rep
from statistics_core import read_jsonl
from collections import Counter,defaultdict

def one(folder,first):
    rows=read_jsonl(folder/'rows.jsonl')
    if first:rep.core.validate(rows)
    else:rep.validate(rows)
    wires={(w['pair'],w['id']):w for w in read_jsonl(folder/'wire.jsonl')}
    check(len(rows)==len(wires),'receipt_count')
    index={(v['id'],v['client'],v['seed'],v['hint'],v['arm']):v for v in rows}
    chosen='candidate' if first else 'guarded'
    def wire(r):return wires[r['pair'],r['id']]
    def responses(r):
        return [e['digest'] for e in wire(r)['events'] if e['name']=='lab_begin' and e['decision'] is None]
    def requests(r):return [t['requestDigest'] for t in wire(r)['turns']]
    def classify(r):
        if r['example']:return 'prior_with_signature' if r['signature'] else 'prior_alone'
        if not r['signature']:return 'no_example_or_signature'
        if r['anchor']=='changed':return 'changed'
        if r.get('fallback'):return 'current_only_authorization'
        return 'current_only'
    all_rows=Counter()
    for r in rows:
        check(r['actorDigest']==wire(r)['actorDigest'],'source')
        all_rows['attempts']+=1
        for k in ['tokens','inputTokens','outputTokens','rounds','passed','applied','wrongAction','staleAction',
                  'proposalWrong','read','delivered','example','signature','clientOk','staleExposure']:
            all_rows[k]+=r[k]
        all_rows['withoutProposal']+=r['operation']=='absent'
        all_rows['parallel']+=r['stop']=='parallel_actions'
        all_rows['explicitAbstention']+=r['operation']=='abstain'
        all_rows['parallelTokens']+=r['tokens'] if r['stop']=='parallel_actions' else 0
        all_rows['staleWithExample']+=r['staleAction'] and r['example']
        all_rows['adopted']+=r['adopted'] is True
    detail=defaultdict(Counter)
    owners=defaultdict(set)
    for (k,cli,seed,hint,arm),a in index.items():
        if arm!=chosen:continue
        for base in (['current'] if first else ['current','candidate']):
            b=index[k,cli,seed,hint,base]
            for group in ('all',classify(a)):
                key=base,group,hint
                owners[key].add(k)
                tally=detail[key]
                tally['n']+=1
                for field in ('passed','wrongAction','read','tokens'):
                    tally['measured_'+field]+=a[field]
                    tally['reference_'+field]+=b[field]
                    if field in ('passed','wrongAction'):
                        tally['new_'+field]+=a[field] and not b[field]
                        tally['lost_'+field]+=b[field] and not a[field]
                tally['sameFirstResult']+=bool(responses(a)) and responses(a)==responses(b)
                tally['sameRequests']+=bool(requests(a)) and requests(a)==requests(b)
                tally['sameSavedBytes']+=a['fileDigest']==b['fileDigest']
                tally['sameTokens']+=a['tokens']==b['tokens']
                tally['sameOutcome']+=a['passed']==b['passed'] and a['wrongAction']==b['wrongAction']
                tally['exampleUnknown']+=a['adopted'] is None
                tally['matchesDisplayedPrior']+=a['matchedPrior'] and a['example']
    return dict(role='post-hoc descriptive',measured=chosen,allAssignments=all_rows,
           paths=[dict(reference=k[0],surface=k[1],hint=k[2],owners=len(owners[k]),**t) for k,t in sorted(detail.items())])

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('first',type=Path);p.add_argument('second',type=Path);p.add_argument('output',type=Path)
    a=p.parse_args()
    report=dict(first=one(a.first,True),second=one(a.second,False))
    put(a.output,report)
    print('Accounting by delivered evidence, no pooled effect',*[v['allAssignments']['attempts'] for v in report.values()])
