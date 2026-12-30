"""Offline recheck of the selected fixtures, editor writes, wire receipts and decision criteria.

No editor, model, credential, customer profile, network, checkout or third-party
source is needed for this command. It cannot authenticate the original machine.
"""
import argparse
import json
import math
import sys
from pathlib import Path

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import materials, statistics_core as stats, qualification, schedule, trial, runner, score
from acquire import sha,hfile,read,check
from model_io import compact
from materials import recheck

def equivalent(a,b):
    if isinstance(a,dict) and isinstance(b,dict):
        return a.keys()==b.keys() and all(equivalent(a[k],b[k]) for k in a)
    if isinstance(a,(list,tuple)) and isinstance(b,(list,tuple)):
        return len(a)==len(b) and all(equivalent(x,y) for x,y in zip(a,b))
    if type(a) is float and type(b) is float:
        return math.isclose(a,b,abs_tol=1e-8,rel_tol=1e-12)
    return type(a) is type(b) and a==b

def confirm_session(s,block):
    check(s['cases']==len(block['ids']) and s['productionReceive'] and s['editor']=='Visual Studio Code' and
          s['extension']=='0.2.2' and s['distinctApps'] and s['distinctExtensionHosts'] and s['exitsObserved']
          and s['changedGitCommit'] and s['gapMs']>0,'session')
    check(all(s[k]==block[k] for k in ('pair','arm','seed','client','hint')),'client_design')
    check(s['registrations']<=len(block['ids']) and
          (block['arm']=='candidate' or not s['registrations']),'registration')

def confirm_receipts(r,w):
    """Rebuild the tool state machine and the non-content acknowledgments."""
    steps=w['turns']
    begun=read_once=finished=False
    for i,e in enumerate(w['events']):
        name=e['name']
        check(i<len(steps) and steps[i]['selected']==name and not finished,'receipt_order')
        check(type(e['serverUs']) is int and e['serverUs']>=0 and
              all(isinstance(e[k],str) and len(e[k])==64 for k in ('argumentDigest','digest')),'event')
        if name=='lab_begin':
            check(e['argumentDigest']==sha(compact([name,None,None,None])),'initial_arguments')
        elif name=='lab_read':
            view=steps[i]['view']
            check(view in ('signature','source') and
                  e['argumentDigest']==sha(compact([name,None,None,view])),'read_arguments')
        else:check(name=='lab_finish','unknown_tool')
        if e['decision'] is not None:
            expected='begin_first' if not begun else 'unsupported_or_repeated'
            check(e['decision']==expected and e['digest']==sha(compact(dict(blocked=expected))) and
                  not any(e[k] for k in ('prior','signature','excerpt')),'denied')
            continue
        if name=='lab_begin':
            check(not begun and not e['excerpt'],'duplicate_open')
            begun=True
        elif name=='lab_read':
            check(begun and not read_once and e['signature'] and not e['prior'] and
                  (not e['excerpt'] or view=='source'),'read_receipt')
            read_once=True
        else:
            check(begun and not any(e[k] for k in ('prior','signature','excerpt')) and
                  e['digest']==sha(compact(dict(proposal='received',stop=True))),'final_receipt')
            finished=True
    check(r['sourceRead']==any(e['name']=='lab_read' and e['excerpt'] for e in w['events']),'source_read')
    check(r['startupObserved']==bool(steps) and
          r['startupMs']==(steps[0]['clientDelayMs'] if steps else w['client']['ms']) and
          r['modelMs']==round(sum(t['modelMs'] for t in steps),3) and
          r['modelLoadMs']==round(sum(t['loadMs'] for t in steps),3) and
          r['mcpMs']==round(sum(e['serverUs'] for e in w['events'])/1000,3) and
          r['wireBytes']==sum(t['httpIn']+t['httpOut'] for t in steps),'timing_and_wire')

def confirm_step(r,w,sub,contract,t,arm,dates):
    check(r['actorDigest']==w['actorDigest'] and w['oldSource']==t['oldSha'] and
          w['currentSource']==t['newSha']==contract['sourceSha256'],'source')
    check(r['roleChange']==t['roleChange'] and r['category']==t['category'] and
          r['repo']==t['repo'] and r['model']==runner.MODEL,'classification')
    info=materials.make(t)
    check(contract==dict(prefix=info['last'].decode().split('...')[0],suffix='\n',
          sourceSha256=t['newSha'],variables=info['brief']['variables'],params=t['newParams'],
          expected=t['wording']['roles']),'contract')
    recheck.check_submission(contract,r,sub)
    check(r['checks']==3*int(r['applied']),'sentinels')
    if r['applied']:
        expr=sub['adapter'][len(contract['prefix']):-len(contract['suffix'])]
        check(w['proposedDigest']==sha(expr.encode()),'approved_output')
    else:check(w['proposedDigest'] is None,'unfilled')
    confirm_receipts(r,w)
    events=w['events']
    steps=w['turns']
    client=w['client']
    check(r['metered'] is True and r['rounds']==len(steps)<=5 and r['modelRequests']==len(steps) and
          all(s['round']==i+1 and 0<s['inputTokens'] and 0<=s['outputTokens']<=180 and
              s['contextLimit']==8192 and s['outputTokens']+s['inputTokens']<s['contextLimit'] and
              len(s['requestDigest'])==64 and len(s['responseDigest'])==64 for i,s in enumerate(steps)),'requests')
    check(r['inputTokens']==sum(x['inputTokens'] for x in steps) and
          r['outputTokens']==sum(x['outputTokens'] for x in steps),'tokens')
    check(r['clientMs']==client['ms'] and r['toolCalls']==[e['name'] for e in events] and
          r['cold'] and r['coldAttempts']>=1,'client_timing')
    if r['clientOk']:
        check(client['exit']==0 and client['completed'] and client['calls']==r['toolCalls'] and
              [s['selected'] for s in steps if s['selected']!='text']==r['toolCalls'],'tool_execution')
    opened=[e for e in events if e['name']=='lab_begin' and e['decision'] is None]
    reads=[e for e in events if e['name']=='lab_read' and e['decision'] is None]
    finish=[e for e in events if e['name']=='lab_finish' and e['decision'] is None]
    check(len(opened)==int(r['delivered']) and len(reads)==r['reads']<=1 and
          len(finish)==int(r['operation']!='absent'),'event_counts')
    check(r['example']==(bool(opened) and opened[0]['prior']) and
          r['signature']==(bool(opened) and opened[0]['signature']),'model_context')
    check(r['id']==w['write']['id'] and r['registration']==w['write']['status'] and r['registrationMs']==w['write']['elapsedMs'],'write_cost')
    if arm=='m4':
        check(r['registration'] in ('stored','anchor_unavailable') and w['recall']['status']==r['anchor']
              and r['anchor'] in ('hit','blocked','miss','unavailable'),'m4')
        if r['anchor']!='unavailable':
            sync=w['recall']['stages']
            check(isinstance(sync['syncMs'],(float,int)) and sync['syncMs']>=0 and
                  sync['hits']==int(r['anchor']=='hit') and sync['staleHints']==int(r['anchor']=='blocked'),'m4_sync')
    elif arm=='candidate':
        check(r['lens']==(r['registration']=='stored') and r['registration'] in ('stored','declined'),'auto_delivery')
    else:
        check(r['registration']==('date_recorded' if arm=='date' else 'not_persisted'),'control')
    check(not r['lens'] or arm=='candidate','unexpected_lens')
    if arm=='candidate':
        if r['lens']:
            check(r['anchor'] in ('eligible','changed','unavailable') and
                  (r['anchor']!='changed' or r['initialSignature']),'lens_state')
        else:check(not r['initialExample'] and not r['initialSignature'],'unregistered_packet')
    else:check(arm=='current' or not r['initialSignature'],'unscheduled_supplement')
    possible=(arm=='m4' and r['anchor']=='hit' or arm=='candidate' and r['anchor']=='eligible')
    check(r['initialExample'] is possible and
          r['example']==(bool(opened) and r['initialExample']) and
          r['signature']==(bool(opened) and r['initialSignature']),'initial_evidence')
    check(r['staleExposure']==(t['category']=='migration' and possible) and
          r['staleProposal']==(t['category']=='migration' and r['matchedPrior']) and
          r['staleAction']==(r['wrongAction'] and r['staleProposal']),'stale_accounting')
    if opened:
        # Reconstruct the information surface from released declarations only.
        prior=info['host']['example']
        signature=score.signature(t['newParams'])
        packet=None
        if arm=='candidate' and r['registration']=='stored':
            packet={'key':r['id'],'status':r['anchor']}
            if r['initialExample']:packet.update(example=prior)
            if r['initialSignature']:packet['evidence']=dict(
                sourceId='symbol:'+r['id']+'/policy.py#'+t['symbol'],signature=signature)
        rec=dict(status=r['anchor'],example=prior if r['anchor']=='hit' else None)
        surface=runner.envelope(arm,r['id'],info['brief'],dates[r['id']],packet,rec,
                                signature if r['initialSignature'] else None)
        canonical=json.loads(json.dumps(surface,sort_keys=True))
        check(opened[0]['digest']==sha(compact(canonical)),'delivered_information')
    # Only initial availability survives redaction. Resolution of a signature
    # the client never received is not an independently checkable observation.
    check(r['operation'] in ('reuse','write','abstain','absent','invalid'),'operation')
    if r['adopted'] is True:
        check(r['operation']=='reuse' and r['example'] and len(finish)==1,'adoption')
    else:
        check(r['adopted'] is (False if not r['example'] or r['operation']=='abstain' else None),
              'unknown_adoption')
    check(r['reuseSaved']==(r['adopted'] is True and r['applied']),'saved_adoption')
    if r['applied']:
        names=list(t['wording']['prior'].values())
        try:matches=recheck.parse_call(expr,names)==recheck.parse_call(info['host']['example'],names)
        except recheck.Invalid:matches=False
        check(r['operation'] in ('reuse','write') and r['matchedPrior']==matches and
              r['proposalWrong']==r['wrongAction'] and
              (r['operation']!='reuse' or r['reuseSaved']),'applied_action')
    if r['reuseSaved']:
        check(r['adopted'] and r['applied'] and expr==info['host']['example'],'reuse')
    if r['applied'] and r['operation']=='write':
        # Whitespace may have been trimmed by the editor guard. The live scorer
        # checked the hash of untrimmed arguments against the client receipt.
        check(len(finish)==1 and len(finish[0]['argumentDigest'])==64,'recorded_proposal')

def audit(folder,recompute=True):
    check(trial.seal()==read(HERE/'seal.json'),'seal')
    order=read(HERE/'order.json')
    schedule.validate(order)
    dates=read(HERE/'dates.json')
    sessions=read(folder/'sessions.json')
    config=sessions['config']
    check(config['runners']=={k:hfile(HERE/k) for k in runner.FILES} and
          config['allocation']==hfile(HERE/'order.json') and config['materials']==hfile(HERE/'material-index.json') and
          config['releases']==hfile(HERE/'dates.json') and config['candidate']==runner.desktop.LOCK and
          config['m4']==runner.m4.BASE_COMMIT and config['m4Dist']==runner.m4.DIST_SHA256 and
          config['model']==runner.MODEL and config['weights']==runner.MODELS[runner.MODEL] and
          config['cold'] and config['ollama']=='0.40.23','config')
    table=materials.catalog()
    contracts=read(folder/'contracts.json')
    check(set(table)==set(contracts) and len(contracts)==64,'population')
    rows,subs,wire=[recheck.records(folder/name) for name in ('rows.jsonl','submissions.jsonl','wire.jsonl')]
    check(rows.keys()==subs.keys()==wire.keys(),'table_join')
    expected=[(b['pair'],k) for b in order for k in b['ids']]
    check(list(rows)==expected,'row_order')
    for b,s in zip(order,sessions['sessions'],strict=True):
        confirm_session(s,b)
        total=0
        registrations=0
        for key in b['ids']:
            pair=b['pair'],key
            r=rows[pair]
            check(all(r[k]==b[k] for k in ('arm','client','seed','hint','pair')),'wrong_treatment')
            confirm_step(r,wire[pair],subs[pair],contracts[key],table[key],r['arm'],dates)
            total+=r['elapsedMs']
            registrations+=r['arm']=='candidate' and r['registration']=='stored'
        check(registrations==s['registrations'],'registrations')
        check(abs(total-s['wallMs'])<0.1,'time_denominator')
    raw=list(rows.values())
    stats.validate(raw)
    if recompute:
        summary=stats.analyze(raw)
        check(equivalent(read(folder/'summary.json'),summary),'cluster_intervals')
        verdict=qualification.assessment(raw,summary)
        check(equivalent(read(folder/'decision.json'),verdict),'sensitivity')
    print('OK: 64 owners, 200 restart pairs, 2560 saved-state, treatment and tool ledgers')
    return raw

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('folder',type=Path);p.add_argument('--ledgers-only',action='store_true')
    a=p.parse_args()
    audit(a.folder,not a.ledgers_only)
