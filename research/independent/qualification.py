"""Roadmap decisions are distinct from numerical criteria and operational checks."""
from __future__ import annotations
from pathlib import Path
import argparse,collections,sys
sys.path.insert(0,str(Path(__file__).resolve().parent))
from acquire import put,check,read
import statistics_core as core
from statistics import fmean,median

def assessment(rows,summary):
    rows=core.validate(rows)
    groups={n:[] for n in ('same_roles','revised_roles','ambiguous','repeat','transfer')}
    slots=read(Path(__file__).with_name('roster.json'))['selected']
    edge,=[r['id'] for r in slots if r['parent']==69]
    for r in rows:
        name=r['category']
        if name=='migration':
            name='ambiguous' if r['id']==edge else 'revised_roles' if r['roleChange'] else 'same_roles'
        groups[name].append(r)
    out={}
    for group,data in groups.items():
        check(bool(data),'unknown_category')
        pop=[]
        for client in core.CLIENTS:
            for hint in core.HINTS:
                for arm in core.ARMS:
                    sub=[r for r in data if (r['client'],r['hint'],r['arm'])==(client,hint,arm)]
                    pop.append(dict(client=client,hint=hint,arm=arm,n=len(sub),owners=len({r['repo'] for r in sub}),
                        **{k:sum(r[k] for r in sub) for k in ('passed','wrongAction','staleAction','reads','tokens','proposalWrong','example','signature','delivered')}))
        out[group]=pop
    # Keep all frozen IDs in the main report. Recompute the complete paired analysis
    # for the 63 unambiguous cases, excluding the documented name-change edge.
    reduced=[r for r in rows if r['id']!=edge]
    short=core._comparisons(core._groups(reduced),sorted({r['repo'] for r in reduced},key=str.casefold))
    strict=core._gate(short,False)
    primary=core._gate(summary['comparisons'],False)
    hinted=core._gate(summary['comparisons'],True)
    support=[]
    for c in summary['comparisons']:
        if c['kind']!='arm' or c['client']=='all' or c['left']['hint'] or c['right']['arm'] not in ('none','m4'):continue
        for key in ('wrongAction','staleAction'):
            counts=c['paired'][key]
            n=counts['leftOnly']+counts['rightOnly']
            support.append(dict(client=c['client'],reference=c['right']['arm'],metric=key,
                   discordant=n,indeterminateWhenAllEqual=n==0))
    check(len(support)==8,'support')
    reasons=[]
    if not primary['passes']:reasons.append('primary_thresholds_not_jointly_met')
    if not strict['passes']:reasons.append('sensitivity_does_not_support_promotion')
    if any(r['indeterminateWhenAllEqual'] for r in support):reasons.append('paired_zero_error_contrast_uninformative')
    if not all(x['clientOk'] for x in rows):reasons.append('incomplete_tool_paths')
    if any(x['staleExposure'] and x['arm']=='candidate' for x in rows):reasons.append('obsolete_candidate_exposure')
    if any(s['oppositeIntervals'] for s in core._sensitivity(summary['comparisons'])
            if s['client'] in core.CLIENTS and s['baseline'] in ['m4','none']):reasons.append('hint_reversal')
    health={}
    for name in ('none','date','m4','candidate','current'):
        pop=[r for r in rows if r['arm']==name]
        health[name]=dict(n=len(pop),registrations=collections.Counter(r['registration'] for r in pop),
          decisions=collections.Counter(str(r['anchor']) for r in pop),notDelivered=sum(not r['delivered'] for r in pop),
          wrongDecisions=sum(r['staleExposure'] for r in pop),clientFailures=sum(not r['clientOk'] for r in pop),
          readOnlyRequests=sum(r['reads'] for r in pop),preloadRetries=sum(r['coldAttempts']-1 for r in pop))
    return dict(schema='kairos-m7-decision/1',population=len(rows),nominal=primary,withReminder=hinted,
        restrictions=reasons,decision='hold' if reasons else 'numerical_support_only',
        noPolicyChange=True,disagreementSupport=support,health=health,types=out,
        ambiguity=dict(task=edge,owners=63,explanation='Role set changed and old call binds to a renamed destination.',
                       decision=strict,comparisons=[c for c in short if c['kind']=='arm' and not c['left']['hint']]))
if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('folder',type=Path);p.add_argument('out',type=Path)
    args=p.parse_args()
    outcome=assessment(core.read_jsonl(args.folder/'rows.jsonl'),read(args.folder/'summary.json'))
    put(args.out,outcome)
    print(outcome['decision'],outcome['restrictions'])
