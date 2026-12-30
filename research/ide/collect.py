"""Offline reader of actual VS Code receipts and saved files. No editor, model or package execution."""
from pathlib import Path
import argparse, collections, hashlib, json, math, sys, statistics
sys.path.insert(0,str(Path(__file__).resolve().parent))
import cases

HERE=Path(__file__).parent
def load(file):return json.loads(file.read_bytes())
def sha(data):return hashlib.sha256(data).hexdigest()
def write(path,data):
    with path.open('x',encoding='utf8',newline='\n') as f:
        json.dump(data,f,ensure_ascii=False,sort_keys=True,indent=2);f.write('\n')

def check(ok,msg):
    if not ok:raise ValueError(msg)

def applications(pair,expected):
    a,b=pair['seed'],pair['receive']
    check(all(s['exitCode']==0 and s['extensionActive'] and s['trusted'] and s['editor']=='Visual Studio Code'
              and len(s['events'])==expected for s in (a,b)),'process')
    check(a['version']==b['version'] and a['node']==b['node'] and b['installed'] and b['production'],'package')
    check(a['pid']!=b['pid'] and a['appPid']!=b['appPid'] and a['exitedNs']<b['startedNs']
          and a['hostStart']<b['hostStart'] and b['hostStart']>a['exitedNs']/1e6-1000,'no_restart')
    check(all(e['selected'] and e['status']=='saved' for e in a['events']),'seed')
    check([r['id'] for r in a['events']]==[r['id'] for r in b['events']],'pair_mismatch')
    return dict(editor=a['editor'],version=a['version'],node=a['node'],newApp=True,newExtensionHost=True,
                completedBeforeNextStart=True,installedVsix=True,firstSessionMs=a['appSessionMs'],
                secondSessionMs=b['appSessionMs'],gapMs=round((b['startedNs']-a['exitedNs'])/1e6,3))

def expected(row,arm):
    if arm in ('mapped','current'):return 'current'
    if row['category']=='migration' or row.get('scenario') in ('rename-keyword','positional-only'):return 'changed'
    if row.get('scenario') in ('deleted-file','rename-target','ambiguous','malformed'):return 'unavailable'
    return None if arm=='symbol' and row['category']!='native' else 'eligible'

def check_packet(raw,row,arm):
    status=raw['status']
    exp=expected(row,arm)
    check(exp==status if exp else status in ('eligible','changed'),'unexpected_gate')
    check(raw['lens'] and raw['example']==(status=='eligible'),'automatic_packet')
    if status in ('current','changed'):check(raw['signature'],'missing_evidence')
    if status=='unavailable':check(not raw['signature'] and not raw['example'],'unavailable_leak')
    if row['category']=='transfer' or arm=='mapped_plus':
        check(raw['signature'],'missing_current_declaration')
    if row.get('scenario')=='default':check('defaults-changed' in raw['flags'] and raw['signature'],'default_drift')

def check_scenarios(path,data,cache):
    pair=load(path/'pair.json')
    counts=collections.Counter()
    checks=[]
    apps=applications(pair,len(data))
    for row in pair['receive']['events']:
        key=row['id']
        t=data[key]
        item=cases.material(t,cache)
        check_packet(row,t,'binding')
        details=load(path/(key+'.observation.json'))
        p=details['packet']
        # JS JSON.stringify of the received, ordered object is the recorded hash.
        check(sha(json.dumps(p,ensure_ascii=False,separators=(',',':')).encode())==row['packetHash'],'bad_packet_hash')
        check(p['status']==row['status'] and p['key']==key,'wrong_key')
        if p['status']=='eligible':
            check(p['example']==item['host']['example'],'wrong_eligible_body')
        else:
            check('example' not in p and item['host']['example'] not in json.dumps(details),'blocked_leak')
        if p.get('evidence'):
            check(p['evidence']['sourceId'].startswith('symbol:'+key+'/policy.py#') and
                  p['evidence']['signature'].startswith('api('),'wrong_provenance')
        counts[row['status']]+=1
        checks.append(dict(id=key,category=t['category'],scenario=t.get('scenario'),status=row['status'],
                           signature=row['signature'],example=row['example'],lens=row['lens'],
                           flags=row['flags'],deliveryMs=row['deliveryMs'],verified=True))
    check(set(data)=={r['id'] for r in checks},'missing_cases')
    return dict(sessions=apps,counts=counts,cases=checks)

def main(run,out,cache):
    pin=load(run/'design.json')
    plan=load(HERE/'order.json')
    check(pin['mode']=='paired' and pin['manifest']==sha((HERE/'cases.json').read_bytes()),'manifest')
    check(pin['order']==sha((HERE/'order.json').read_bytes()) and len(plan)==20,'order')
    for name,h in pin['harness'].items():check(sha((HERE/name).read_bytes())==h,'driver_changed')
    frozen=cases.catalog()
    data={k:v for k,v in frozen.items() if v['category']!='native'}
    rows=[];sessions=[];submissions=[]
    for batch in plan:
        number=batch['pair']
        home=run/('pair-%02d'%number)
        check(load(home/'complete.json')==dict(pair=number,receipt=sha((home/'pair.json').read_bytes())),'pair_receipt')
        pair=load(home/'pair.json')
        app=applications(pair,24)
        check(set(data)=={r['id'] for r in batch['cases']},'roster')
        first=pair['seed']['events']
        sessions.append(dict(pair=number,**app,registrations=len(first),
            onboardingMs=round(sum(r['elapsedMs'] for r in first),3)))
        for spec,raw in zip(batch['cases'],pair['receive']['events'],strict=True):
            key=spec['id']; arm=spec['arm']; t=data[key]
            check(key==raw['id'],'id')
            check_packet(raw,t,arm)
            check(raw['format']==('map' if arm in ('mapped','mapped_plus') else 'call'),'format')
            if arm in ('binding','symbol','mapped_plus'):check(raw['mode']==('symbol' if arm=='symbol' else 'binding'),'mode')
            directory=home/'fixture'/key
            score=cases.grade(t,cache,directory)
            check(score['sourceIntact'] and score['adapterIntact'],'edited_outside_range')
            saved=(directory/'adapter.py').read_bytes()
            check(sha(saved)==raw['fileDigest'] and score['changed']==raw['applied'],'did_not_save')
            assistant=raw['assistant']
            check(assistant['inputTokens']>0 and assistant['outputTokens']<=112 and len(assistant['requestHash'])==64 and
                  assistant['inputTokens']+assistant['outputTokens']<4096,'usage')
            check(assistant['applied']==raw['applied'] and assistant['action'] in ('reuse','map','write','invalid'),'bad_end')
            # A write that happens to match is not proof of adoption.
            explicitly=True if assistant['action']=='reuse' else None if raw['example'] else False
            check(not explicitly or raw['example'],'unsupported_reuse')
            rows.append(dict(id=key,repo=t['repo'],category=t['category'],arm=arm,pair=number,model=batch['model'],
                seed=batch['seed'],client='vscode',status=raw['status'],lens=raw['lens'],flags=raw['flags'],
                delivered=raw['example'],evidence=raw['signature'],exampleUsed=explicitly,applied=raw['applied'],
                passed=score['passed'],usedOldSyntax=score['usedOldSyntax'],checks=score['checks'],
                action=assistant['action'],reason=assistant.get('reason',score['reason']),
                inputTokens=assistant['inputTokens'],outputTokens=assistant['outputTokens'],
                tokens=assistant['inputTokens']+assistant['outputTokens'],deliveryMs=raw['deliveryMs'],
                modelMs=assistant['modelMs'],elapsedMs=raw['elapsedMs'],requestHash=assistant['requestHash'],
                packetHash=raw['packetHash'],fileDigest=raw['fileDigest']))
            submissions.append(dict(pair=number,id=key,adapter=saved.decode('utf8'),sha256=sha(saved)))
    check(len(rows)==480 and len({(r['id'],r['model'],r['seed'],r['arm']) for r in rows})==480,'incomplete')
    out.mkdir(parents=True)
    for name,items in [('rows',rows),('submissions',submissions)]:
        with (out/(name+'.jsonl')).open('x',encoding='utf8',newline='\n') as f:
            for row in items:print(json.dumps(row,ensure_ascii=False,separators=(',',':')),file=f)
    write(out/'sessions.json',dict(entries=sessions,versions=pin))
    print('verified',len(rows),'deliveries and independent disk checks,',len(sessions),'session pairs')

if __name__=='__main__':
    ap=argparse.ArgumentParser()
    for name in ['run','out','cache']:ap.add_argument('--'+name,type=Path,required=True)
    ap.add_argument('--smoke',action='store_true')
    opts=ap.parse_args()
    if opts.smoke:
        result=check_scenarios(opts.run,cases.catalog(),opts.cache)
        write(opts.out,result)
        print(result['counts'])
    else:main(opts.run,opts.out,opts.cache)
