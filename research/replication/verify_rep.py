"""No model, database, source archive or editor needed. Recheck the exported ledgers."""
import argparse, collections, json, sys
from pathlib import Path
HERE=Path(__file__).resolve().parent
sys.path[:0]=[str(HERE),str(HERE.parent/'independent')]
import materials, replication, rep_runner, score_rep, statistics_rep
import verify_evidence as first
from acquire import sha,check,hfile,read
from model_io import compact
from materials import recheck

def guarded(r,w,sub,contract,t,dates):
    """Check exact edit, independent binding and treatment restrictions including refused calls."""
    m=materials.make(t)
    k=t['id']
    example=m['host']['example']
    check(r['actorDigest']==w['actorDigest'] and w['oldSource']==t['oldSha'] and
          w['currentSource']==t['newSha']==contract['sourceSha256'],'source')
    check(r['roleChange']==t['roleChange'] and r['category']==t['category'] and r['repo']==t['repo']
          and r['model']==rep_runner.MODEL,'identity')
    applied,passed=recheck.check_submission(contract,r,sub)
    check(r['checks']==3*int(applied),'sentinels')
    calls=w['events'];turns=w['turns'];client=w['client']
    first.confirm_receipts(r,w)
    check(len(turns)==r['rounds'] and r['metered'] and all(
        s['round']==i+1 and 0<s['inputTokens'] and 0<=s['outputTokens']<=180
        and s['outputTokens']+s['inputTokens']<s['contextLimit']==8192 and
        len(s['requestDigest'])==len(s['responseDigest'])==64 for i,s in enumerate(turns)),'rounds')
    for key in ('inputTokens','outputTokens'):
        check(r[key]==sum(t[key] for t in turns),'usage')
    check(r['clientMs']==client['ms'] and r['toolCalls']==[c['name'] for c in calls],'turn_names')
    if r['clientOk']:
        check(client['exit']==0 and client['completed'] and client['calls']==r['toolCalls'] and
              [s['selected'] for s in turns if s['selected']!='text']==r['toolCalls'],'executed')
    events=[e for e in calls if not e['decision']]
    names=[e['name'] for e in events]
    check(names.count('lab_begin')==int(r['delivered']) and names.count('lab_read')==r['reads']
          and names.count('lab_finish')==int(r['operation']!='absent'),'step_count')
    check(r['registration']==w['write']['status'] and w['write']['id']==k and
          r['registrationMs']==w['write']['elapsedMs'] and not w['recall'],'registration')
    packet=None
    sig=score_rep.signature(contract['params'])
    status=r['anchor']
    check(r['registration'] in ('stored','current_only','declined'),'authority')
    if status is not None:
        check(status in ('eligible','changed','current') and r['lens'] and r['packetDigest'] and
              (r['registration']=='stored' or (r['registration']=='current_only' and status=='current')),'context')
        packet=dict(key=k,status=status)
        if status=='eligible':
            check(set(t['wording']['prior'].values())==set(contract['variables']) and
                  t['category']!='migration','no_ineligible_history')
            packet['example']=example
        else:
            packet['evidence']=dict(sourceId='symbol:'+k+'/policy.py#'+t['symbol'],signature=sig)
    else:check(not r['lens'] and r['packetDigest'] is None and not applied,'missing_context')
    check(r['fallback']==(status=='current' and r['registration']=='current_only')
          and r['initialExample']==(status=='eligible') and r['initialSignature']==(status in ('changed','current')),
          'guarded_surface')
    if r['delivered']:
        view=rep_runner.envelope('guarded',k,m['brief'],dates[k],packet,{},sig)
        check(events[0]['digest']==sha(compact(json.loads(json.dumps(view,sort_keys=True)))) and
              events[0]['prior']==r['example'] and events[0]['signature']==r['signature'],'delivered')
    refusal=r['guardDeclined']
    check((w['declinedCall'] is not None)==refusal==bool(r['guardReason']) and
          r['conflict']==(r['guardReason']=='ROLE_CONFLICT'),'refusal_flag')
    if applied or refusal:
        expression=(sub['adapter'][len(contract['prefix']):-len(contract['suffix'])] if applied
                    else w['declinedCall'])
        check(r['clientOk'] and sha(expression.encode())==w['proposedDigest'],'proposal_digest')
        actual=recheck.destinations(expression,contract['variables'],contract['params'])
        check(actual is not None and r['proposalWrong']==(actual!=contract['expected']),'attempted_roles')
        if r['example']:
            old=recheck.destinations(example,contract['variables'],contract['params'])
            check(old is not None and (actual!=old)==r['conflict'],'same_roles')
        else:check(not r['conflict'],'no_comparison')
        if r['operation']=='reuse':check(r['adopted'] and expression==example,'reuse')
        if refusal:
            check(not applied and r['guardReason'] in ('ROLE_CONFLICT','NO_EVIDENCE','INVALID_CALL','UNBINDABLE_CALL')
                  and (r['guardReason']=='NO_EVIDENCE')==(status is None),'reason')
        old_names=list(t['wording']['prior'].values())
        try:equal=recheck.parse_call(expression,old_names)==recheck.parse_call(example,old_names)
        except recheck.Invalid:equal=False
        check(equal==r['matchedPrior'],'historical_syntax')
    else:check(w['proposedDigest'] is None,'no_proposal')

def audit(folder,recompute=True):
    locked=replication.seal()
    check(locked==read(HERE/'seal.json') and first.materials.HERE==HERE,'changed_study')
    report=read(folder/'sessions.json')
    config=report['config']
    check(all(locked[k]==config[k] for k in ('m4','m4Dist','candidate','guarded','model','weights')) and
          config['allocation']==locked['orders'] and config['materials']==hfile(HERE/'material-index.json') and
          config['releases']==hfile(HERE/'dates.json') and config['cold'] and config['ollama']=='0.40.23'
          and config['runners']=={k:hfile(HERE/k) for k in rep_runner.FILES},'configuration')
    roster=materials.catalog()
    plan=read(HERE/'order.json');dates=read(HERE/'dates.json')
    checks=read(folder/'contracts.json')
    check(set(checks)==set(roster),'roster')
    for k,t in roster.items():
        m=materials.make(t)
        pre,post=m['last'].decode().split('...')
        check(checks[k]==dict(prefix=pre,suffix=post,variables=m['brief']['variables'],params=t['newParams'],
            expected=t['wording']['roles'],sourceSha256=t['newSha']),'contract')
    rows,subs,wire=[recheck.records(folder/f) for f in ('rows.jsonl','submissions.jsonl','wire.jsonl')]
    check(rows.keys()==subs.keys()==wire.keys() and list(rows)==[(b['pair'],k) for b in plan for k in b['ids']],'design')
    data=list(rows.values())
    statistics_rep.validate(data)
    for b,s in zip(plan,report['sessions'],strict=True):
        arm=b['arm']
        if arm=='guarded':
            check(all(s[key]==b[key] for key in ('pair','seed','arm','client','hint')) and
                  s['cases']==len(b['ids']) and s['editor']=='Visual Studio Code' and s['extension']=='0.2.3'
                  and s['productionReceive'] and s['distinctApps'] and s['distinctExtensionHosts'] and
                  s['changedGitCommit'] and s['exitsObserved'] and s['gapMs']>0,'guarded_session')
        else:first.confirm_session(s,b)
        total=registered=0
        for k in b['ids']:
            ix=b['pair'],k
            row=rows[ix]
            check(all(row[v]==b[v] for v in ('pair','arm','seed','hint','client')),'mixed_cells')
            if arm=='guarded':guarded(row,wire[ix],subs[ix],checks[k],roster[k],dates)
            else:
                check(wire[ix]['declinedCall'] is None and row['guardReason'] is None,'foreign_decline')
                first.confirm_step(row,wire[ix],subs[ix],checks[k],roster[k],arm,dates)
            total+=row['elapsedMs']
            registered+=arm in ('candidate','guarded') and row['registration']=='stored'
        check(registered==s['registrations'] and abs(total-s['wallMs'])<.1,'session_cost')
    if recompute:
        expected=statistics_rep.analyze(data)
        check(first.equivalent(json.loads(json.dumps(expected)),read(folder/'summary.json')),'statistics')
    print('Verified',len(data),'assignments,',len(plan),'restart pairs,',
          sum(r['conflict'] for r in data),'confirmed role conflicts')
    return data

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('folder',type=Path);p.add_argument('--ledgers-only',action='store_true')
    args=p.parse_args()
    audit(args.folder,not args.ledgers_only)
