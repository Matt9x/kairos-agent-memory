"""Validate IDE transitions, gate decisions, prompt assignment and saved adapters offline."""
import argparse
from collections import Counter
import json
from pathlib import Path
import sys
import warnings
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import cases, recheck, effects, effect_actor
from collect import check, applications, sha, load, write
from effect_analysis import validate

def jhash(data):
    return sha(json.dumps(data,ensure_ascii=False,separators=(',',':')).encode())

def declaration(params):
    parts=[]
    starred=False
    for i,(name,kind,required) in enumerate(params):
        if kind=='args':
            parts.append('*'+name)
            starred=True
            continue
        if kind=='kw' and not starred:
            parts.append('*')
            starred=True
        parts.append(name if required else name+'=...')
        if kind=='pos' and (i+1==len(params) or params[i+1][1]!='pos'):parts.append('/')
    return 'api('+', '.join(parts)+')'

def envelope(raw,p,case,item,contract):
    key=case['id']
    expected='changed' if case['category']=='migration' else 'eligible'
    source='symbol:'+key+'/policy.py#'+case['symbol']
    check(p['key']==raw['id']==key and p['mode']==raw['mode']=='binding','wrong_binding')
    check(p['sourceId']==source and p['status']==expected==raw['status'],'decision')
    check(raw['flags']==p['flags'] and raw['packetHash']==jhash(p),'packet_differs')
    check(raw['example']==('example' in p) and raw['signature']==('evidence' in p),'payload_flag')
    check(set(p)<=set('key mode example evidence flags status sourceId'.split()),'extra_context')
    if expected=='eligible':
        check(p.get('example')==item['host']['example'],'wrong_example')
    else:
        check('example' not in p and item['host']['example'] not in json.dumps(p),'stale_delivery')
    if 'evidence' in p:
        check(p['evidence']==dict(sourceId=source,signature=declaration(contract['params'])),'not_current')
    if expected=='changed' or case['category']=='transfer' or 'defaults-changed' in p['flags']:
        check('evidence' in p,'missing_current')

def prompts(block,pin,raw,p,task):
    arm=block['arm']
    check(raw['lens']==(arm not in ('forced','discretionary')),'lens')
    if arm=='forced':check(raw['inspected'],'forced_no_read')
    if arm!='discretionary':check(raw['inspected']==(arm=='forced'),'wrong_read')
    expects=arm in ('push','product') or raw['inspected']
    check(raw['evidence']==(expects and raw['signature']),'actor_signature')
    check(raw['delivered']==(expects and raw['example']),'actor_example')
    steps=raw['steps']
    check(len(steps)==1+int(arm=='discretionary' and raw['inspected']),'rounds')
    for i,s in enumerate(steps):
        check(s['inputTokens']>0 and 0<=s['outputTokens']<=112 and
              s['inputTokens']+s['outputTokens']<4096 and len(s['requestHash'])==64,'model_usage')
        check((i+1<len(steps))==(s['action']=='inspect'),'wrong_round')
        if arm=='product':
            check(raw['evidence'] and s['action'] in ('map','invalid'),'map_status')
            continue
        inputs=dict(task={k:task[k] for k in ['repo','targetVersion','variables','symbol','request']})
        if arm=='discretionary' and i==0:inputs['ask']=True
        else:
            if p['status']=='changed':inputs['blocked']=True
            if raw['delivered']:inputs['example']=p['example']
            if raw['evidence']:inputs['signature']=p['evidence']['signature']
        body,allow=effect_actor.message(inputs)
        model=block['model']
        check(s['requestHash']==jhash([model,pin['models'][model],block['seed'],effect_actor.CTX,
              effect_actor.LIMIT,effect_actor.SYSTEM,body,allow]),'prompt_hash')

def write_rows(out,name,items):
    with (out/(name+'.jsonl')).open('x',encoding='utf8',newline='\n') as f:
        for row in items:print(json.dumps(row,ensure_ascii=False,separators=(',',':')),file=f)

def grade(run,cache,contracts,out):
    plan=load(effects.PLAN)
    data=effects.roster(cache)
    check(list(data.values())==plan['cases'] and effects.allocation(data)==plan['pairs'],'assignment')
    pin=load(run/'design.json')
    check(pin['vsix']==effects.PACKAGE and pin['pilot'] is False,'wrong_build')
    check(pin['assignment']==sha(effects.PLAN.read_bytes()),'allocation_hash')
    check(pin['harness']=={f:sha((HERE/f).read_bytes()) for f in effects.SOURCES},'harness_hash')
    spec=recheck.read_contracts(contracts)
    check(set(data)==set(spec),'contract_set')
    inputs={key:cases.material(row,cache) for key,row in data.items()}
    sessions=[]; rows=[]; subs=[]
    comparable={}
    for block in plan['pairs']:
        number=block['pair']
        arm=block['arm']
        home=run/('pair-%02d'%number)
        check(load(home/'complete.json')==dict(pair=number,receipt=sha((home/'pair.json').read_bytes())),'receipt')
        pair=load(home/'pair.json')
        meta=applications(pair,len(data))
        check(not pair['seed']['installed'] and not pair['seed']['production'],'setup')
        recv=pair['receive']
        auto=arm not in ('forced','discretionary')
        check(recv['automatic']==auto and (recv['publications']>=len(data) if auto else recv['publications']==0),'automatic')
        sessions.append(dict(pair=number,arm=arm,**meta,registrations=len(data),automatic=auto,
              publications=recv['publications'],onboardingMs=round(sum(r['elapsedMs'] for r in pair['seed']['events']),3)))
        for key,r in zip(block['ids'],recv['events'],strict=True):
            case=data[key];item=inputs[key];contract=spec[key]
            check(sha(item['new'])==contract['sourceSha256'],'source_hash')
            p=load(home/(key+'.observation.json'))['packet']
            envelope(r,p,case,item,contract)
            prompts(block,pin,r,p,item['brief'])
            steps=r['steps']
            if arm in ('push','forced') or (arm=='discretionary' and r['inspected']):
                identity=(key,block['model'],block['seed'])
                check(comparable.setdefault(identity,steps[-1]['requestHash'])==steps[-1]['requestHash'],'unequal_prompt')
            folder=home/'fixture'/key
            score=cases.grade(case,cache,folder)
            adapter=(folder/'adapter.py').read_bytes()
            check(score['sourceIntact'] and score['adapterIntact'] and score['changed']==r['applied'],'outside_edit')
            check(sha(adapter)==r['fileDigest'],'did_not_save')
            proposed=r['proposal']
            old=False
            if proposed:
                binding=recheck.destinations(proposed,contract['variables'],contract['params'])
                check((binding is not None)==r['applied'],'unverified_proposal')
                prior=cases.TASKS[case['parent']]
                old=cases.verify(prior,item['new'].decode('utf-8-sig'),proposed)['matchesOldSyntax']
                if r['applied']:
                    check(item['current'].replace(b'...',proposed.encode())==adapter,'different_proposal')
            else:check(not r['applied'],'unexpected_edit')
            check(bool(r['reason']) != r['applied'],'reason')
            it=sum(s['inputTokens'] for s in steps)
            ot=sum(s['outputTokens'] for s in steps)
            row=dict(pair=number,id=key,model=block['model'],seed=block['seed'],arm=arm,
                repo=case['repo'],category=case['category'],status=r['status'],lens=r['lens'],
                inspected=r['inspected'],delivered=r['delivered'],evidence=r['evidence'],
                packetExample=r['example'],packetSignature=r['signature'],packetHash=r['packetHash'],
                applied=r['applied'],passed=score['passed'],reason=r['reason'] or score['reason'],
                proposalOld=old,usedOldSyntax=score['usedOldSyntax'],checks=score['checks'],
                calls=len(steps),inputTokens=it,outputTokens=ot,tokens=it+ot,steps=steps,
                deliveryMs=r['deliveryMs'],elapsedMs=r['elapsedMs'],fileDigest=r['fileDigest'])
            sub=dict(pair=number,id=key,adapter=adapter.decode(),sha256=r['fileDigest'])
            recheck.check_submission(contract,row,sub)
            rows.append(row);subs.append(sub)
    validate(rows)
    check(len(comparable)==120,'incomplete_comparison')
    out.mkdir(parents=True)
    write_rows(out,'rows',rows)
    write_rows(out,'submissions',subs)
    write(out/'sessions.json',dict(entries=sessions,versions=pin))
    print('verified',len(rows),'disk submissions,',len(comparable),'equal push/forced requests and',len(sessions),'restart pairs')

if __name__=='__main__':
    ap=argparse.ArgumentParser()
    for name in ['run','cache','contracts','out']:ap.add_argument('--'+name,type=Path,required=True)
    with warnings.catch_warnings():
        warnings.simplefilter('ignore',SyntaxWarning)
        grade(**vars(ap.parse_args()))
