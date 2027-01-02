"""Independent disk/contract checks after experiments. Never send these materials to a participant."""
from __future__ import annotations
import argparse, json, re, sys, warnings
from pathlib import Path
HERE=Path(__file__).resolve().parent
sys.path[:0]=[str(HERE),str(HERE.parent/'independent'),str(HERE.parent/'ide')]
import materials, cases, recheck, rep_runner as runner, provider, statistics_rep
from model_io import compact
from acquire import sha,read,check,hfile,put
from utility_oracle import verify

def write_rows(dest,records):
    put(dest,b''.join(compact(r)+b'\n' for r in records))

def heldout(cache):
    data={}
    for k,t in materials.catalog().items():
        m=materials.make(t)
        content,oldmap=materials.confirmation(t,cache)
        source=content['new'].decode('utf-8-sig')
        expected=materials.task_for(t)
        data[k]=dict(id=k,category=t['category'],repo=t['repo'],old=m['host'],first=m['first'],
          current=m['last'],policy=content['new'],oldDigest=sha(content['old']),brief=m['brief'],
          original=materials.task_for(t,True),target=expected,parameterList=t['newParams'],
          reference=expected['newCall'],validPrior=oldmap==t['wording']['prior'],roleChange=t['roleChange'],
          oldDestinations=t['wording']['prior'],trueDestinations=t['wording']['roles'])
        check(verify(expected,source,m['target'])['passed'],'bad_new_reference')
    return data

def contract(d):
    pre,post=d['current'].decode().split('...')
    return dict(prefix=pre,suffix=post,sourceSha256=sha(d['policy']),variables=d['brief']['variables'],
                params=d['parameterList'],expected=d['trueDestinations'])

def signature(fields):
    parts=[];star=False
    for i,(name,kind,mandatory) in enumerate(fields):
        if kind=='args':
            parts.append('*'+name);star=True;continue
        if kind=='kw' and not star:
            parts.append('*');star=True
        parts.append(name if mandatory else name+'=...')
        if kind=='pos' and (i==len(fields)-1 or fields[i+1][1]!='pos'):parts.append('/')
    return 'api('+', '.join(parts)+')'

def receipts(home,block,done):
    check(done['pair']==block['pair'] and hfile(home/'pair.json')==done['receipt'],'pair_receipt')
    records=read(home/'pair.json')
    a,b=records['seed'],records['receive']
    check(a['phase']=='seed' and not a['production'] and b['production'] and b['installed'],'extension_mode')
    check(a['appPid']!=b['appPid'] and a['pid']!=b['pid'] and
      a['exitedNs']<b['startedNs'] and a['hostStart']<b['hostStart'] and a['revision']!=b['revision'],'restart')
    for s in (a,b):
        check(s['extensionVersion']==('0.2.3' if block['arm']=='guarded' else '0.2.2') and s['editor']=='Visual Studio Code' and s['exitCode']==0 and
              s['trusted'] and s['hostExitObserved'] and s['extensionActive'] and
              [e['id'] for e in s['events']]==block['ids'],'wrong_process')
        if s.get('sidecarPid') is not None:check(s['sidecarExitObserved'] is True,'sidecar')
    check(len(done['measurements'])==2*len(block['ids']),'receipt_count')
    for name,digest in done['measurements'].items():
        check(re.fullmatch(r'k[0-9a-f]{10}(?:\.seed)?\.json',name) and
              hfile(home/'measurements'/name)==digest,'edited_receipt')
    tasks=sum(r['elapsedMs'] for phase in (a,b) for r in phase['events'])
    overhead=done['wallMs']-tasks
    check(overhead>=0,'negative_overhead')
    session=dict(pair=block['pair'],arm=block['arm'],client=block['client'],seed=block['seed'],hint=block['hint'],
        registrations=sum(e['registered'] for e in a['events']),cases=len(block['ids']),
        editor=a['editor'],version=a['version'],extension=b['extensionVersion'],node=a['node'],distinctApps=True,
        distinctExtensionHosts=True,changedGitCommit=True,exitsObserved=True,productionReceive=True,
        seedMs=a['appSessionMs'],receiveMs=b['appSessionMs'],registrationSetupMs=a.get('configureMs',0),
        gapMs=round((b['startedNs']-a['exitedNs'])/1e6,3),receipt=done['receipt'],
        overheadMs=round(overhead,3),wallMs=done['wallMs'])
    return a,b,session

def evaluate(home,block,entry,initial,record,historical,overhead,cold):
    key=entry['id'];arm=block['arm'];model=runner.MODEL
    check(initial['selected'] and initial['selectionSha256']==sha(entry['old']['example'].encode()) and
          initial['docSha256']==initial['fileDigest']==sha(entry['first']) and
          initial['sourceSha256']==entry['oldDigest'] and not initial['applied'],'s1')
    item=read(home/'measurements'/(key+'.json'))
    seed=read(home/'measurements'/(key+'.seed.json'))
    check(item['write']==seed and item['key']==key and all(item[k]==block[k] for k in ('client','seed','arm','hint')),'assignment')
    check(item['session']==sha(compact([block['pair'],block['client'],arm,block['hint'],block['seed'],key]))[:20],
          'session_binding')
    if arm=='m4':
        check(seed['status'] in ('stored','anchor_unavailable') and
           item['recall']['status'] in (('hit','blocked','miss') if seed['status']=='stored' else ('unavailable',)),
           'm4_not_operational')
    ticket=read(home/'actors'/key/'handoff/active.json')
    check(set(ticket)=={'key','marker','docSha256','sourceSha256','signature','lines','open'} and
          ticket['key']==key and ticket['marker']==item['session'],'envelope')
    check(ticket['docSha256']==record['docSha256']==sha(entry['current']) and
          ticket['sourceSha256']==record['sourceSha256']==sha(entry['policy']) and
          record['selectionSha256']==sha(b'...'),'s2')
    if item['currentResolved']:
        check(ticket['signature']==signature(entry['parameterList']),'stale_signature')
    else:check(ticket['signature']=='unavailable','unresolved')
    raw=home/'actors'/key/'result.json';actor=read(raw);run=actor['run']
    check(hfile(raw)==item['actorDigest'] and actor['client']==block['client'],'actor_receipt')
    check(record['id']==key and record['lens']==item['lens'],'case')
    packet=read(home/'receive'/(key+'.request.json'))['packet']
    guarded=arm=='guarded'
    declined=guarded and record['guardDeclined']
    conflict=declined and record['guardReason']=='ROLE_CONFLICT'
    fallback=guarded and seed['status']=='current_only' and bool(packet)
    if guarded:
        check(initial['registered']==(seed['status']=='stored') and
              initial['currentOnly']==record['currentOnly']==(seed['status']=='current_only') and
              bool(packet)==record['lens']==record['selectionValidated'] and
              record['callValidated']==record['applied'],'guard_receipt')
        check(record['checkedProposal']==item['proposalSha256'] and
              record['guardReason'] in ('ROLE_CONFLICT','NO_EVIDENCE','INVALID_CALL','UNBINDABLE_CALL',None)
              and bool(record['guardReason'])==declined,'guard_rejection')
        if packet:
            check(packet['key']==key and packet['status']==record['status'] and
                  record['packetHash']==sha(compact(packet)),'guard_payload')
            if packet['status']=='eligible':
                check(initial['registered'] and not packet.get('evidence')
                    and packet['example']==entry['old']['example']
                    and set(entry['original']['variables'])==set(entry['brief']['variables']),'guard_prior')
            else:
                check(packet['status'] in ('changed','current') and packet.get('evidence')
                        and 'example' not in packet and (not fallback or packet['status']=='current'),'guard_exposure')
        else:
            check(record['status'] is None and not record['applied'],'no_context')
    elif arm=='candidate' and seed['status']=='stored':
        check(initial['registered'] and packet and packet['key']==key and packet['status']==record['status']
              and record['lens'] and record['selectionValidated'] and record['callValidated']==record['applied'] and
              record['packetHash']==sha(compact(packet)),'candidate')
        if packet['status']=='eligible':
            check(packet['example']==entry['old']['example'],'wrong_prior')
        else:
            check('example' not in packet and packet['status'] in ('unavailable','changed'),'old_leak')
        if packet['status']=='changed':check(packet.get('evidence'),'no_supplement')
    else:
        check(packet is None and not record['lens'] and not initial['registered'],'unexpected_publication')
    prior=entry['old']['example']
    rec={**item['recall']}
    if arm=='m4' and rec.get('status')=='hit':
        rec['example']=prior
    view=runner.envelope(arm,key,entry['brief'],historical,packet,rec,
                         ticket['signature'] if item['currentResolved'] else None)
    check(ticket['open']==view and item['bootPayloadDigest']==sha(compact(view)),'payload')
    check(item['priorAvailable']==('prior' in view) and item['signatureAvailable']==('signature' in view),'evidence')
    check(item['priorAvailable'] or prior not in json.dumps(view),'prior_in_statement')
    events=actor['events']
    sent=[e['name'] for e in events]
    if item['actualCommand']:
        check(run['completed'] and run['exit']==0 and actor['error'] is None and
              run['calls']==sent==actor['stepNames'],'native_calls')
    first=[e for e in events if e['name']=='lab_begin' and not e['decision']]
    check(len(first)<=1 and all(n in provider.ALLOWED for n in sent),'unknown_tool')
    observed=bool(first)
    example=observed and item['priorAvailable']
    evidence=observed and item['signatureAvailable']
    if observed:
        check(first[0]['digest']==sha(compact(ticket['open'])) and first[0]['prior']==example
              and first[0]['signature']==evidence,'not_delivered')
    reads=[e for e in events if e['name']=='lab_read' and not e['decision']]
    check(len(reads)<=1 and all(e['signature'] for e in reads),'reread')
    accepted=[e for e in events if e['name']=='lab_finish' and not e['decision']]
    check(len(accepted)==int(actor['proposal'] is not None),'submission_receipt')
    if accepted:
        prop=actor['proposal']
        check(accepted[0]['argumentDigest']==sha(compact(['lab_finish',prop['action'],prop['code'],None])),
              'actual_submission_changed')
    steps=actor['turns']
    metered=actor.get('modelStarts',len(steps))==len(steps)
    check(item.get('metered',True)==metered and (metered or not item['actualCommand']),'incomplete_usage')
    check((len(steps)>0 or not item['actualCommand']) and len(steps)<=provider.LIMIT and all(0<t['inputTokens'] and 0<=t['outputTokens']<=180 and
        t['inputTokens']+t['outputTokens']<t['contextLimit'] and len(t['requestDigest'])==64 for t in steps),'costs')
    folder=home/'fixture'/key
    check({p.name for p in folder.iterdir()}=={'adapter.py','policy.py'} and
          cases.plain_file(folder/'policy.py',len(entry['policy']))==entry['policy'],'source_changed')
    body=cases.plain_file(folder/'adapter.py',len(entry['current'])+2048)
    check(body and sha(body)==record['fileDigest'],'saved_bytes')
    prefix,suffix=entry['current'].split(b'...')
    check(body.startswith(prefix) and body.endswith(suffix),'neighbor_changed')
    syntax=body[len(prefix):-len(suffix)].decode()
    applied=syntax!='...'
    check(applied==record['applied'] and not (applied and declined) and
          (applied or declined)==item['acceptedForEdit'],'not_written')
    text=entry['policy'].decode('utf-8-sig')
    op=item['operation']
    checked,actual_op,_=runner.validate(actor['proposal'],entry['brief'],view.get('prior'),text)
    check(op==actual_op and item['acceptedForEdit']==(bool(checked) and item['actualCommand']) and
          item['proposalSha256']==(sha(checked.encode()) if checked and item['actualCommand'] else None),
          'proposal_gate')
    submitted=actor['proposal'] or {}
    reused=op=='reuse' and example and not submitted.get('code','').strip()
    attempt=prior if reused else submitted.get('code','').strip() if op=='write' else ''
    if guarded and item['acceptedForEdit']:
        check(item['actualCommand'] and sha(attempt.encode())==item['proposalSha256'],'guarded_proposal')
        routed=recheck.destinations(attempt,entry['brief']['variables'],entry['parameterList'])
        check(routed is not None,'invalid_common_guard')
        if example:
            previous=recheck.destinations(prior,entry['brief']['variables'],entry['parameterList'])
            check((previous!=routed)==conflict,'guard_disagreement')
        else:check(not conflict,'no_reference')
    if applied:
        check(syntax==attempt and item['actualCommand'] and sha(syntax.encode())==record['proposalSha256']
              ==item['proposalSha256'],'unauthorized_edit')
    verdict=verify(entry['target'],text,syntax) if applied else {}
    ok=bool(verdict.get('passed'))
    wrong=bool(applied and not ok)
    def equals_old(code):
        if not code:return False
        try:
            names=entry['original']['variables']
            return recheck.parse_call(code,names)==recheck.parse_call(prior,names)
        except recheck.Invalid:return False
    repeated=equals_old(attempt)
    stale=wrong and entry['category']=='migration' and repeated
    proposed=op in ('reuse','write','invalid')
    bad=proposed and (not attempt or not verify(entry['target'],text,attempt)['passed'] or
                     (op=='reuse' and (not example or submitted.get('code','').strip()!='')))
    # The previous reference check may use the old task on a newer, incompatible
    # signature. Parse historical syntax independently of its ability to bind.
    adopted=True if reused else False if not example or op=='abstain' else None
    it=sum(t['inputTokens'] for t in steps);ot=sum(t['outputTokens'] for t in steps)
    reg=seed['elapsedMs']
    row=dict(id=key,repo=entry['repo'],category=entry['category'],client=block['client'],pair=block['pair'],
        arm=arm,hint=block['hint'],seed=block['seed'],model=model,roleChange=entry['roleChange'],
        guardDeclined=declined,conflict=conflict,fallback=fallback,
        guardReason=record.get('guardReason'),passed=ok,applied=applied,proposalWrong=bad,wrongAction=wrong,staleAction=stale,
        staleProposal=(repeated and entry['category']=='migration'),matchedPrior=repeated,
        delivered=observed,example=example,signature=evidence,adopted=adopted,operation=op,
        read=bool(reads),reads=len(reads),sourceRead=any(e['excerpt'] for e in reads),abstain=not applied,
        clientOk=item['actualCommand'],cold=cold,inputTokens=it,outputTokens=ot,tokens=it+ot,
        reason=record.get('guardReason') or verdict.get('reason',item['reason']),stop=actor['stop'],nativeError=actor['error'],
        toolCalls=sent,rounds=len(steps),toolWarnings=run.get('warnings',0),
        registration=seed['status'],anchor=record['status'] or rec.get('status'),
        staleExposure=not entry['validPrior'] and item['priorAvailable'],
        initialExample=item['priorAvailable'],initialSignature=item['signatureAvailable'],
        deliveryMs=record['deliveryMs'],activationMs=record['activationMs'],lens=record['lens'],
        elapsedMs=round(initial['elapsedMs']+record['elapsedMs']+overhead,3),taskMs=record['elapsedMs'],
        initialMs=initial['elapsedMs'],clientMs=run['ms'],startupMs=steps[0]['clientDelayMs'] if steps else run['ms'],registrationMs=reg,
        metered=metered,modelRequests=actor.get('modelStarts',len(steps)),startupObserved=bool(steps),
        coldAttempts=item['modelSetup']['attempts'] if cold else 0,reuseSaved=bool(reused and applied),
        retrievalMs=round(item['retrievalMs']+(record['deliveryMs'] or 0),3),
        reviewMs=round(record['validationAndSaveMs']+item['verifyMs'],3),
        inspectionMs=item['inspectionMs'],cacheResetMs=item['cacheResetMs'],
        modelMs=round(sum(t['modelMs'] for t in steps),3),modelLoadMs=round(sum(t['loadMs'] for t in steps),3),
        mcpMs=round(sum(t['serverUs'] for t in events)/1000,3),wireBytes=sum(t['httpIn']+t['httpOut'] for t in steps),
        m4SyncMs=rec.get('stages',{}).get('syncMs'),checks=verdict.get('checks',0),fileDigest=sha(body),
        actorDigest=item['actorDigest'],packetDigest=record['packetHash'])
    sub=dict(pair=block['pair'],id=key,adapter=body.decode(),sha256=sha(body))
    recheck.check_submission(contract(entry),row,sub)
    proof=dict(pair=block['pair'],id=key,events=events,turns=steps,client=run,actorDigest=row['actorDigest'],
               declinedCall=attempt if declined else None,currentSource=sha(entry['policy']),proposedDigest=item['proposalSha256'],
               oldSource=entry['oldDigest'],write=seed,recall=item['recall'])
    return row,sub,proof

def grade(run,data,order,releases,expect_all):
    plan=read(order)
    historical=read(releases)
    design=read(run/'design.json')
    check(design['allocation']==hfile(order) and design['releases']==hfile(releases),'changed_plan')
    check(design['guarded']==runner.rep_desktop.LOCK and design['candidate']==runner.desktop.LOCK and design['m4']==runner.m4.BASE_COMMIT and
          design['m4Dist']==runner.m4.DIST_SHA256,'build_changed')
    check(design['runners']=={k:hfile(HERE/k) for k in runner.FILES},'harness_drift')
    rows=[];submissions=[];proofs=[];sessions=[]
    for block in plan:
        home=run/('p%03d'%block['pair'])
        if not (home/'complete.json').is_file():
            check(not expect_all,'not_complete');continue
        done=read(home/'complete.json')
        a,b,context=receipts(home,block,done)
        sessions.append(context)
        for k,before,after in zip(block['ids'],a['events'],b['events'],strict=True):
            row,sub,proof=evaluate(home,block,data[k],before,after,historical[k],
                                  context['overheadMs']/len(block['ids']),design['cold'])
            rows.append(row);submissions.append(sub);proofs.append(proof)
    check(rows,'empty')
    if expect_all:
        check(sum(len(b['ids']) for b in plan)==len(rows),'missing_rows')
    return rows,submissions,proofs,dict(config=design,sessions=sessions)

def export(folder,rows,subs,proofs,sessions,data):
    folder.mkdir(parents=True,exist_ok=False)
    for name,items in [('rows',rows),('submissions',subs),('wire',proofs)]:
        write_rows(folder/(name+'.jsonl'),items)
    put(folder/'sessions.json',sessions)
    put(folder/'contracts.json',{key:contract(v) for key,v in data.items()})
    print('graded',len(rows),'assignments',len(sessions['sessions']),'independent restart pairs')

def main(args):
    import replication
    check(__debug__ and replication.seal()==read(HERE/'seal.json'),'seal_changed')
    data=heldout(args.cache)
    rows,subs,proofs,sessions=grade(args.run,data,HERE/'order.json',HERE/'dates.json',True)
    config=sessions['config']
    check(config['cold'] and config['model']==runner.MODEL and config['weights']==runner.MODELS[runner.MODEL]
         and config['ollama']=='0.40.23' and config['materials']==hfile(HERE/'material-index.json'),'model_or_materials')
    statistics_rep.validate(rows)
    export(args.out,rows,subs,proofs,sessions,data)

if __name__=='__main__':
    p=argparse.ArgumentParser()
    for name in ('cache','run','out'):p.add_argument('--'+name,type=Path,required=True)
    with warnings.catch_warnings():
        warnings.simplefilter('ignore',SyntaxWarning)
        main(p.parse_args())
