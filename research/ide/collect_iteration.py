"""Offline checks for live, balanced comparisons of the two packaged builds."""
from pathlib import Path
import argparse, sys
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
from collect import applications,check,load,sha,write
from collect_effects import envelope, write_rows
from iterate import DIGESTS,FILES,VERSIONS,order
import cases,effects,recheck

from iteration_metrics import compare

def main(run,cache,contracts,out):
    specs=effects.roster(cache)
    bindings=recheck.read_contracts(contracts)
    pin=load(run/'design.json')
    check(pin['vsix']==DIGESTS and pin['order']==order(),'builds')
    check(pin['harness']=={k:sha((HERE/k).read_bytes()) for k in FILES},'changed_driver')
    items={key:cases.material(t,cache) for key,t in specs.items()}
    rows=[];subs=[];sessions=[]
    for b in order():
        number=b['pair']
        home=run/('pair-%02d'%number)
        check(load(home/'complete.json')==dict(pair=number,receipt=sha((home/'pair.json').read_bytes())),'pair_check')
        pair=load(home/'pair.json')
        apps=applications(pair,30)
        build=b['build']
        check(pair['receive']['build']==build,'wrong_package')
        sessions.append(dict(pair=number,build=build,**apps,registrations=30,
            onboardingMs=round(sum(e['elapsedMs'] for e in pair['seed']['events']),3)))
        for key,r in zip(b['ids'],pair['receive']['events'],strict=True):
            spec=specs[key]; contract=bindings[key]
            p=load(home/(key+'.observation.json'))['packet']
            envelope(r,p,spec,items[key],contract)
            check(r['lens'] and r['signature'] and key==r['id'],'case')
            folder=home/'fixture'/key
            verdict=cases.grade(spec,cache,folder)
            file=(folder/'adapter.py').read_bytes()
            result=r['result']
            check(sha(file)==r['fileDigest'] and verdict['sourceIntact'] and verdict['adapterIntact'] and
                  verdict['changed']==result['applied'],'invalid_edit')
            params=contract['params']
            unique=len(contract['variables'])==1 and sum(t[2] for t in params)==1 and all(t[1]!='args' for t in params)
            local=r['local']
            check(local==(result['action']=='local_map') and local==(unique and build==VERSIONS[1]),'route')
            if local:
                check(result['modelMs']==0 and not result['requestHash'] and r['authorizations']==0,'local_billed')
            else:check(len(result['requestHash'])==64 and result['inputTokens']>0,'request_missing')
            row=dict(id=key,pair=number,repo=spec['repo'],category=spec['category'],build=build,
              model=b['model'],seed=b['seed'],unique=unique,local=local,authorizations=r['authorizations'],
              approvals=r['approvals'],delivered=r['example'],evidence=r['signature'],status=r['status'],
              packetHash=r['packetHash'],applied=result['applied'],passed=verdict['passed'],
              inputTokens=result['inputTokens'],outputTokens=result['outputTokens'],
              tokens=result['inputTokens']+result['outputTokens'],action=result['action'],checks=verdict['checks'],
              reason=result.get('reason',verdict['reason']),usedOldSyntax=verdict['usedOldSyntax'],
              deliveryMs=r['deliveryMs'],elapsedMs=r['elapsedMs'],modelMs=result['modelMs'],
              requestHash=result['requestHash'],fileDigest=r['fileDigest'])
            sub=dict(pair=number,id=key,adapter=file.decode(),sha256=sha(file))
            recheck.check_submission(contract,row,sub)
            rows.append(row);subs.append(sub)
    report=compare(rows)
    out.mkdir(parents=True)
    write_rows(out,'rows',rows)
    write_rows(out,'submissions',subs)
    write(out/'sessions.json',dict(entries=sessions,versions=pin))
    write(out/'summary.json',report)
    print('approved writes',sum(r['applied'] for r in rows),'local previews',sum(r['local'] for r in rows))

if __name__=='__main__':
    p=argparse.ArgumentParser()
    for k in ['run','cache','contracts','out']:p.add_argument('--'+k,type=Path,required=True)
    main(**vars(p.parse_args()))
