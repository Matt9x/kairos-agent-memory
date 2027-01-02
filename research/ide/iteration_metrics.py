"""Pure, offline package-comparison statistics."""
import statistics

VERSIONS=['0.2.0','0.2.2']

def check(value,reason):
    if not value:raise ValueError(reason)

def block(rows,versions):
    report={}
    for build in versions:
        a=[r for r in rows if r['build']==build]
        n=len(a)
        passed=sum(r['passed'] for r in a)
        tokens=sum(r['tokens'] for r in a)
        report[build]=dict(n=n,passed=passed,tokens=tokens,applied=sum(r['applied'] for r in a),
            perSuccess=tokens/passed if passed else None,local=sum(r['local'] for r in a),
            approvals=sum(r['approvals'] for r in a),authorizations=sum(r['authorizations'] for r in a),
            migrationStale=sum(r['usedOldSyntax'] and r['category']=='migration' for r in a),
            delivered=sum(r['delivered'] for r in a),
            meanDeliveryMs=statistics.fmean(r['deliveryMs'] for r in a),
            medianDeliveryMs=statistics.median(r['deliveryMs'] for r in a),
            meanElapsedMs=statistics.fmean(r['elapsedMs'] for r in a),
            medianElapsedMs=statistics.median(r['elapsedMs'] for r in a))
    return report

def compare(rows,versions=VERSIONS):
    groups={}
    for r in rows:
        pair=groups.setdefault((r['id'],r['model'],r['seed']),{})
        check(r['build'] in versions and r['build'] not in pair,'duplicate')
        pair[r['build']]=r
    check(len(groups)==120 and len(rows)==240,'factorial')
    pairs=[(p[versions[0]],p[versions[1]]) for p in groups.values()]
    check(all(a['packetHash']==b['packetHash'] for a,b in pairs),'evidence_changed')
    check(all(b['local'] or a['requestHash']==b['requestHash'] for a,b in pairs),'different_requests')
    check(all((not a['local']) and b['local']==a['unique'] for a,b in pairs),'local_path')
    check(all(r['tokens']==r['inputTokens']+r['outputTokens'] and r['authorizations']==int(not r['local'])
              and r['approvals']==int(r['applied']) and (r['tokens']==0)==r['local'] for r in rows),'usage')
    check(all(r['applied'] or not r['passed'] for r in rows),'missing_apply')
    scores=[int(b['passed'])-int(a['passed']) for a,b in pairs]
    blocks=[]
    for i in range(4):
        pop=[(a,b) for a,b in pairs if (a['pair']-1)//2==i]
        check(len(pop)==30 and all((b['pair']-1)//2==i for a,b in pop),'order')
        blocks.append(dict(model=pop[0][0]['model'],seed=pop[0][0]['seed'],beforeFirst=pop[0][0]['pair']<pop[0][1]['pair'],
          meanDeliveryDeltaMs=statistics.fmean(b['deliveryMs']-a['deliveryMs'] for a,b in pop),
          meanElapsedDeltaMs=statistics.fmean(b['elapsedMs']-a['elapsedMs'] for a,b in pop)))
    return dict(schema='kairos-ide-iteration/1',arms=block(rows,versions),unique=block([r for r in rows if r['unique']],versions),
        model=block([r for r in rows if not r['unique']],versions),blocks=blocks,
        wins=scores.count(1),losses=scores.count(-1),ties=scores.count(0),
        uniqueTasks=len({r['id'] for r in rows if r['unique']}),
        matchedModelRequests=sum(not b['local'] for a,b in pairs),
        sameRequestDifferentOutcome=sum(not b['local'] and a['passed']!=b['passed'] for a,b in pairs),
        medianPairedDeliveryDeltaMs=statistics.median(b['deliveryMs']-a['deliveryMs'] for a,b in pairs))
