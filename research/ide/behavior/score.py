"""Grade the installed-version study from complete session receipts and actual saved files."""
from __future__ import annotations
import argparse
from pathlib import Path
import sys
sys.path.insert(0,str(Path(__file__).resolve().parent))
from installed import (HERE,IDE,ORDER,FILES,ARMS,data,load,check,sha,lab,effects,cases,recheck)
from accept import isolate,probe,controls
from collect import applications,write
from collect_effects import envelope,prompts,declaration,jhash,write_rows
from review import summarize,validate

def check_map(raw,packet,item,t,contract,arm):
    expected='current' if arm=='mapped' else 'changed' if t['category']=='migration' else 'eligible'
    check(raw['format']=='map' and raw['lens'] and raw['status']==expected==packet['status'],'wrong_map_mode')
    check(raw['packetHash']==jhash(packet) and raw['signature'] and packet['key']==t['id'],'map_packet')
    check(packet['evidence']==dict(sourceId='symbol:'+t['id']+'/policy.py#'+t['symbol'],
        signature=declaration(contract['params'])),'current_signature')
    check(raw['example']==(expected=='eligible') and raw['example']==('example' in packet),'exposure')
    if expected=='eligible':
        check(packet['example']==item['host']['example'],'old_example')
    else:check(item['host']['example'] not in str(packet),'withheld')
    s=raw['assistant']
    check(s['action'] in ('invalid','map') and s['applied']==raw['applied'] and s['inputTokens']>0 and
          0<=s['outputTokens']<=112 and s['inputTokens']+s['outputTokens']<4096 and len(s['requestHash'])==64,'usage')
    return s

def main(run,cache,scratch,out):
    isolate(scratch)
    plan,materials,contracts=data(cache)
    check(plan==load(ORDER),'version_pins')
    hist=controls(plan,materials,contracts)
    ref={r['id']:r['reference']['groups'] for r in hist}
    pin=load(run/'design.json')
    check(pin['vsix']==effects.PACKAGE and not pin['pilot'] and pin['runtimeOrder']==sha(ORDER.read_bytes()),'design')
    check(pin['acceptance']=={k:sha((HERE/k).read_bytes()) for k in FILES},'acceptance_changed')
    check(pin['harness']=={f:sha((IDE/f).read_bytes()) for f in effects.SOURCES},'harness_changed')
    roster={r['id']:r for r in plan['cases']}
    rows=[];submissions=[];sessions=[]
    for b in plan['pairs']:
        n=b['pair'];arm=b['arm']
        home=run/('pair-%02d'%n)
        check(load(home/'complete.json')==dict(pair=n,receipt=sha((home/'pair.json').read_bytes())),'receipt')
        pair=load(home/'pair.json')
        meta=applications(pair,len(roster))
        sessions.append(dict(pair=n,arm=arm,**meta,registrations=len(roster),
                             onboardingMs=round(sum(e['elapsedMs'] for e in pair['seed']['events']),3)))
        for key,r in zip(b['ids'],pair['receive']['events'],strict=True):
            item=materials[key]; t=roster[key]; contract=contracts[key]
            check(r['id']==key and r['lens'],'wrong_event')
            p=load(home/(key+'.observation.json'))['packet']
            if arm in ('no_context','push'):
                envelope(r,p,t,item,contract)
                prompts(b,pin,r,p,item['brief'])
                s=r['steps'][0]
                given=r['delivered'];evidence=r['evidence']
                reason=r['reason']
            else:
                s=check_map(r,p,item,t,contract,arm)
                given=r['example'];evidence=r['signature']
                reason=s.get('reason')
            folder=home/'fixture'/key
            check({e.name for e in folder.iterdir()}=={'policy.py','adapter.py'},'extra_edit')
            check(cases.plain_file(folder/'policy.py',len(item['new']))==item['new'],'policy_changed')
            raw=cases.plain_file(folder/'adapter.py',len(item['current'])+2048)
            check(raw and sha(raw)==r['fileDigest'],'different_saved_bytes')
            adapter=raw.decode()
            check(adapter.startswith(contract['prefix']) and adapter.endswith(contract['suffix']),'surrounding_code')
            expr=adapter[len(contract['prefix']):-len(contract['suffix'])]
            check((expr!='...')==r['applied'],'edit_not_saved')
            if arm in ('no_context','push') and r['applied']:check(expr==r['proposal'],'different_call')
            static=cases.verify(item['target'],item['new'].decode('utf-8-sig'),expr) if r['applied'] else {}
            accepted=probe(t['parent'],contract,expr if r['applied'] else None)
            if accepted['passed']:check(accepted['groups']==ref[key],'missing_groups')
            row=dict(pair=n,id=key,arm=arm,repo=t['repo'],distribution=t['distribution'],version=t['version'],
                model=b['model'],seed=b['seed'],category=t['category'],lens=True,status=r['status'],
                delivered=given,evidence=evidence,applied=r['applied'],passed=static.get('passed',False),
                staleSyntax=r['applied'] and t['category']=='migration' and static['matchesOldSyntax'],
                checks=static.get('checks',0),reason=reason or static.get('reason','unfilled'),
                runtimePassed=accepted['passed'],runtimeReason=accepted['reason'],runtimeCalls=accepted['groups'],
                warnings=accepted['warnings'],flags=r['flags'],fileDigest=r['fileDigest'],packetHash=r['packetHash'],
                requestHash=s['requestHash'],inputTokens=s['inputTokens'],outputTokens=s['outputTokens'],
                tokens=s['inputTokens']+s['outputTokens'],elapsedMs=r['elapsedMs'],deliveryMs=r['deliveryMs'])
            sub=dict(pair=n,id=key,adapter=adapter,sha256=r['fileDigest'])
            recheck.check_submission(contract,row,sub)
            rows.append(row);submissions.append(sub)
    validate(rows,plan,hist)
    out.mkdir(parents=True)
    write_rows(out,'rows',rows)
    write_rows(out,'submissions',submissions)
    write(out/'sessions.json',dict(entries=sessions,versions=pin))
    write(out/'controls.json',hist)
    write(out/'contracts.json',dict(cases=contracts))
    write(out/'summary.json',summarize(rows))
    print('verified',len(rows),'attempts,',len(sessions),'desktop pairs,',len(contracts),'installed distributions')

if __name__=='__main__':
    ap=argparse.ArgumentParser()
    for k in ('run','scratch','cache','out'):ap.add_argument('--'+k,type=Path,required=True)
    main(**vars(ap.parse_args()))
