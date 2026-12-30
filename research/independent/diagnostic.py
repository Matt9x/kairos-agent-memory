"""Secondary diagnostics on a completed factorial trial. These never control promotion."""
import argparse,itertools,math,statistics,collections,json,sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
from acquire import check,put
from statistics_core import validate,read_jsonl,ARMS,CLIENTS,_comparisons,_groups

STAGES=('elapsedMs','initialMs','activationMs','deliveryMs','taskMs','clientMs','startupMs','registrationMs',
        'retrievalMs','reviewMs','inspectionMs','cacheResetMs','modelMs','modelLoadMs','mcpMs','m4SyncMs')
def distribution(collection):
    numbers=sorted(n for n in collection if n is not None)
    if not numbers:return None
    return dict(n=len(numbers),total=round(math.fsum(numbers),3),median=round(statistics.median(numbers),3),
                p95=round(numbers[math.ceil(.95*len(numbers))-1],3))

def describe(rows,wire):
    tally=collections.Counter()
    steps=collections.defaultdict(list)
    cases=collections.Counter()
    transitions=collections.Counter()
    m4=collections.defaultdict(list)
    for r in rows:
        w=wire[r['pair'],r['id']]
        check(r['actorDigest']==w['actorDigest'],'wire')
        tally['actions']+=1
        for flag in ['clientOk','delivered','example','signature','read','sourceRead','applied','passed',
                     'proposalWrong','staleProposal','wrongAction','staleAction','matchedPrior','reuseSaved','lens']:
            tally[flag]+=int(r[flag])
        transitions[(r['stop'] or 'none',r['operation'],r['applied'])]+=1
        tally['explicitAbstentions']+=r['operation']=='abstain'
        tally['withoutSavedEdit']+=not r['applied']
        tally['startupObserved']+=int(r['startupObserved'])
        tally['initialPrior']+=int(r['initialExample'])
        tally['initialSignature']+=int(r['initialSignature'])
        tally['offeredInvalidPrior']+=int(r['staleExposure'])
        tally['receivedInvalidPrior']+=int(r['staleExposure'] and r['example'])
        tally['zeroOutputTurns']+=sum(t['outputTokens']==0 for t in w['turns'])
        tally['toolsSelected']+=sum(t['selected']!='text' for t in w['turns'])
        tally['receiptCount']+=len(w['events'])
        tally['confirmedUnblockedTools']+=sum(not e['decision'] for e in w['events'])
        tally['editsWithStoppedClosingTurn']+=int(r['applied'] and r['stop'] is not None)
        tally['successIfCleanClosureRequired']+=int(r['passed'] and r['stop'] is None)
        if r['example']:
            tally['adoptionUnknown']+=int(r['adopted'] is None)
            tally['adoptionExplicit']+=int(r['adopted'] is True)
            tally['matchedWithoutExplicitUsage']+=int(r['matchedPrior'] and r['adopted'] is None)
        for k in ('modelRequests','tokens','wireBytes'):
            tally[k]+=r[k]
        tally['emptyPreloadRetries']+=r['coldAttempts']-1
        tally['rejectedIncorrectProposal']+=int(r['proposalWrong'] and not r['applied'])
        if r['proposalWrong']:cases[r['reason']]+=1
        if r['arm']=='m4':
            for stage in ('write','recall'):
                parts=w[stage].get('stages',{})
                for metric in ('startupMs','toolMs','exitMs','syncMs','scannedFiles','driftedClaims','updatedSources'):
                    if metric in parts:m4[stage+'_'+metric].append(parts[metric])
        for i,step in enumerate(w['turns']):
            label=('opening' if i==0 else 'after_'+w['events'][i-1]['name'] if len(w['events'])>=i else 'other')
            steps[label].append(step['inputTokens']+step['outputTokens'])
    check(sum(map(sum,steps.values()))==tally['tokens'],'stage_costs')
    return dict(counts=tally,reasons=cases,readFilesPerSuccess=tally['read']/tally['passed'] if tally['passed'] else None,
        stopOperationSaved=[dict(stop=a,operation=b,saved=c,n=count)
                            for (a,b,c),count in sorted(transitions.items())],
        observedStartupMs=distribution(r['startupMs'] for r in rows if r['startupObserved']),
        timings={k:distribution(r[k] for r in rows) for k in STAGES},
        memoryServer={k:distribution(v) for k,v in m4.items()},
        tokensPerStage={k:distribution(v) for k,v in steps.items()})

def analyze(rows,wire):
    rows=validate(rows)
    results=[]
    for cli,hint,arm in itertools.product(CLIENTS,(False,True),ARMS):
        group=[r for r in rows if (r['client'],r['hint'],r['arm'])==(cli,hint,arm)]
        results.append(dict(client=cli,hint=hint,arm=arm,**describe(group,wire)))
    details={}
    for kind in ('repeat','migration','transfer','compatible'):
        picks=[r for r in rows if (r['category']!='migration' if kind=='compatible' else r['category']==kind)]
        owners=sorted({r['repo'] for r in picks},key=str.casefold)
        details[kind]=[d for d in _comparisons(_groups(picks),owners) if d['kind']=='arm' and d['client']!='all'
                      and d['right']['arm'] in ('none','m4','current')]
    return dict(label='secondary descriptive only',descriptions=results,conditioned=details,
         limits=['Elapsed times overlap. No conversion to human work or money.',
                 'readFilesPerSuccess counts explicit tool reads only, including unsuccessful tasks.',
                 'Every tool checks two current files. Every task attempts current declaration inspection.',
                 'Startup uses the CLI duration as a placeholder when the first model request is absent.',
                 'Clean closure sensitivity withholds credit for every flagged closing turn without changing the main grade.',
                 'An exact match does not prove use. Intervention groups were defined before trial outcomes.',
                 'Subtype intervals describe exploratory contrasts only. No multiplicity adjustment.'])

if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('folder',type=Path);p.add_argument('out',type=Path)
    args=p.parse_args()
    wire={(r['pair'],r['id']):r for r in read_jsonl(args.folder/'wire.jsonl')}
    put(args.out,analyze(read_jsonl(args.folder/'rows.jsonl'),wire))
