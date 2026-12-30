"""Independent disk/contract checks after experiments. Never send these materials to a participant."""
from __future__ import annotations
import argparse, collections, json, math, re, statistics, sys, warnings
from pathlib import Path
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE));sys.path.insert(0,str(HERE.parent/'ide'))
import materials, cases, recheck, runner, provider, statistics_core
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

def development(cache):
    data={}
    for t in [r for r in cases.catalog().values() if r['category']!='native'][:8]:
        m=cases.material(t,cache)
        k=t['id']
        params=recheck.parameters(cases.locate(m['new'],t['symbol']),t['symbol'])
        original=cases.TASKS[t['parent']]
        data[k]=dict(id=k,category=t['category'],repo=t['repo'],old=m['host'],first=m['first'],
          current=m['current'],policy=m['new'],oldDigest=sha(m['old']),brief=m['brief'],
          original=original,target=m['target'],parameterList=params,reference=m['target']['newCall'],
          validPrior=t['category']!='migration',roleChange=t['category']=='transfer',
          trueDestinations=recheck.destinations(m['target']['newCall'],m['target']['variables'],params))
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
        check(s['extensionVersion']=='0.2.2' and s['editor']=='Visual Studio Code' and s['exitCode']==0 and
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
    if arm=='candidate' and seed['status']=='stored':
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
    check(applied==record['applied']==item['acceptedForEdit'],'not_written')
    text=entry['policy'].decode('utf-8-sig')
    op=item['operation']
    submitted=actor['proposal'] or {}
    reused=op=='reuse' and example and not submitted.get('code','').strip()
    attempt=prior if reused else submitted.get('code','').strip() if op=='write' else ''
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
        passed=ok,applied=applied,proposalWrong=bad,wrongAction=wrong,staleAction=stale,
        staleProposal=(repeated and entry['category']=='migration'),matchedPrior=repeated,
        delivered=observed,example=example,signature=evidence,adopted=adopted,operation=op,
        read=bool(reads),reads=len(reads),sourceRead=any(e['excerpt'] for e in reads),abstain=not applied,
        clientOk=item['actualCommand'],cold=cold,inputTokens=it,outputTokens=ot,tokens=it+ot,
        reason=verdict.get('reason',item['reason']),stop=actor['stop'],nativeError=actor['error'],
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
               currentSource=sha(entry['policy']),proposedDigest=item['proposalSha256'],
               oldSource=entry['oldDigest'],write=seed,recall=item['recall'])
    return row,sub,proof

def grade(run,data,order,releases,expect_all):
    plan=read(order)
    historical=read(releases)
    design=read(run/'design.json')
    check(design['allocation']==hfile(order) and design['releases']==hfile(releases),'changed_plan')
    check(design['candidate']==runner.desktop.LOCK and design['m4']==runner.m4.BASE_COMMIT and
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

def main(a):
    check(__debug__,'assertions_required')
    if a.dev:
        data=development(a.cache)
    else:
        check(not a.partial,'no_holdout_peeking')
        data=heldout(a.cache)
    rows,subs,proofs,sessions=grade(a.run,data,a.order,a.releases,not a.partial)
    if not a.dev:statistics_core.validate(rows)
    else:
        check(all(r['seed']==81041 and r['tokens']==r['inputTokens']+r['outputTokens'] for r in rows),'wrong_dev_inputs')
    print('verified',len(rows),'incidents',sum(not r['clientOk'] for r in rows),
          'process pairs',len(sessions['sessions']),'incorrect exposures',sum(r['staleExposure'] for r in rows))
    for id_ in sorted({(r['client'],r['arm'],r['hint']) for r in rows}):
        pop=[r for r in rows if (r['client'],r['arm'],r['hint'])==id_]
        print(*id_,len(pop),'correct',sum(r['passed'] for r in pop),'written',sum(r['applied'] for r in pop),
              'delivered',sum(r['delivered'] for r in pop),'reads',sum(r['reads'] for r in pop),
              'tokens',sum(r['tokens'] for r in pop),'meanMs',round(statistics.fmean(r['elapsedMs'] for r in pop)))
    if a.out:
        a.out.mkdir(parents=True)
        write_rows(a.out/'rows.jsonl',rows)
        write_rows(a.out/'submissions.jsonl',subs)
        write_rows(a.out/'wire.jsonl',proofs)
        put(a.out/'sessions.json',sessions)
        put(a.out/'contracts.json',{k:contract(v) for k,v in data.items()})

if __name__=='__main__':
    p=argparse.ArgumentParser()
    for k in ['run','order','releases','cache','out']:p.add_argument('--'+k,type=Path,required=k!='out')
    p.add_argument('--dev',action='store_true')
    p.add_argument('--partial',action='store_true')
    with warnings.catch_warnings():
        warnings.simplefilter('ignore',SyntaxWarning)
        main(p.parse_args())
