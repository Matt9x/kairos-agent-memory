"""Recheck the two-JVM receipts against IDE-saved bytes and the selected VS Code stratum."""
import argparse
import json
from pathlib import Path
import sys
sys.path.insert(0,str(Path(__file__).resolve().parent))
import cases, recheck
from collect import check, load, sha, write
from collect_effects import declaration, write_rows

def collect(run,bridge,cache,contracts,vscode,out):
    data=load(run/'summary.json')
    check(data['unitTestMode'] and data['headless'] and data['distinctJvms'],'test_environment')
    check(sha((run/'kairos-call-evidence.zip').read_bytes())==data['packageSha256'],'wrong_package')
    specs=cases.catalog()
    expected=recheck.read_contracts(contracts)
    check(len(data['observations'])==len(specs)==34,'coverage')
    paired={r['id']:r for r in recheck.records(vscode).values() if r['arm']=='mapped_plus' and
            r['model']=='qwen2.5-coder:7b' and r['seed']==30101}
    check(len(paired)==24,'matching_stratum')
    rows=[]; subs=[]
    for event in data['observations']:
        key=event['key']
        t=specs[key]
        check(event['matchesExpectation'] and event['category']==t['category'],'decision')
        check(event['oldBodyShown']==event['eligible'] and event['current']!=event['unavailable'],'header')
        if t['category']=='native':
            check('response' not in event and not (bridge/(key+'.request.json')).exists(),'control_inference')
            continue
        item=cases.material(t,cache)
        folder=run/'projects'/key
        score=cases.grade(t,cache,folder)
        adapter=(folder/'adapter.py').read_bytes()
        q=bridge/(key+'.request.json')
        request=load(q)
        a=load(bridge/(key+'.response.json'))
        c=load(bridge/(key+'.counts.json'))
        check(key==c['id']==request['key']==a['key'] and c['requestDigest']==sha(q.read_bytes()),'exchange')
        check(request['task']==item['brief'] and request['sourceId']==item['host']['sourceId'],'cross_task')
        check(request['status']==event['expectedStatus']==c['sourceStatus'],'decision')
        check(request.get('example')==(item['host']['example'] if event['eligible'] else None),'old_example')
        check(request['signature']==declaration(expected[key]['params']),'wrong_signature')
        check(c['delivered']==event['eligible'] and c['evidence'] and c['inputTokens']>0,'usage')
        check(score['sourceIntact'] and score['adapterIntact'] and score['changed']==(event['response']=='saved'),'files')
        if score['changed']:
            check(item['current'].replace(b'...',a['code'].encode())==adapter,'unsaved_proposal')
            check(sha(a['code'].encode())==c['proposalDigest'],'changed_response')
        else:check(a.get('abstain') and not c['proposalDigest'],'unexpected_refusal')
        ref=paired[key]
        check(c['model']==ref['model'] and c['seed']==ref['seed'] and c['requestHash']==ref['requestHash'],'prompt_mismatch')
        row=dict(pair=1,id=key,repo=t['repo'],category=t['category'],model=c['model'],seed=c['seed'],arm='mapped_plus',
                 inputTokens=c['inputTokens'],outputTokens=c['outputTokens'],tokens=c['inputTokens']+c['outputTokens'],
                 requestHash=c['requestHash'],modelMs=c['modelMs'],exchangeMs=event['exchangeMs'],
                 headerMs=event['elapsedMs'],status=c['sourceStatus'],delivered=c['delivered'],evidence=c['evidence'],
                 applied=score['changed'],passed=score['passed'],usedOldSyntax=score['usedOldSyntax'],reason=score['reason'],
                 checks=score['checks'],fileDigest=sha(adapter),sameSavedBytes=ref['fileDigest']==sha(adapter))
        sub=dict(pair=1,id=key,adapter=adapter.decode(),sha256=sha(adapter))
        recheck.check_submission(expected[key],row,sub)
        rows.append(row);subs.append(sub)
    check(len(rows)==len({r['id'] for r in rows})==24,'missing_observations')
    out.mkdir(parents=True)
    write_rows(out,'rows',rows)
    write_rows(out,'submissions',subs)
    write(out/'sessions.json',data)
    totals={k:sum(r[k] for r in rows) for k in ('inputTokens','outputTokens','tokens','passed','applied','sameSavedBytes')}
    totals.update(episodes=len(rows),identicalRequests=len(rows),controls=10,headerChecks=len(specs))
    write(out/'summary.json',totals)
    print(json.dumps(totals))

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    for k in ['run','bridge','cache','contracts','vscode','out']:
        parser.add_argument('--'+k,type=Path,required=True)
    collect(**vars(parser.parse_args()))
