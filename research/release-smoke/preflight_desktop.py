"""One isolated VS Code restart pair for the 0.2.4 production API. No inference or outside projects."""
from __future__ import annotations
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import tempfile

HERE = Path(__file__).resolve().parent
RESEARCH = HERE.parent if (HERE.parent / 'replication/rep_desktop.py').is_file() else HERE.parent / 'qualified/research'
PINS = {
    'replication/rep_desktop.py':'48a73ba6a8ff81a8e57509945a33b6f3ec127633ec2589311fd234ad254eb907',
    'independent/desktop.py':'13a11e79f1fb67443a02fe7aff817de7bf64d24b5256e22e7c2b91169fb89b04',
    'ide/vscode_lab.py':'dcd950e5cd43327b2b6c494f6811b6d828540bd45365d709f2c6866a3013f053',
}
FIRST='def quota(first, second):\n    return first - second\n'
NEXT=FIRST.replace('first - second','first - second + 1')
CHANGED=NEXT.replace('first','start')
DUPLICATE=FIRST+'\n'+FIRST
PRIOR='api(x, y)'
SWAP='api(y, x)'
CONFLICT='ROLE_CONFLICT'
KEY='symbol:policy.py#quota'

def need(value,why):
    if not value: raise ValueError(why)

def sha(raw):
    return hashlib.sha256(raw).hexdigest()

def put(path,value):
    path.parent.mkdir(parents=True,exist_ok=True)
    raw=value if isinstance(value,bytes) else (json.dumps(value,indent=2,sort_keys=True)+'\n').encode()
    with path.open('xb') as f: f.write(raw)

def case(name,intent,code,status,reason=None,*,first=FIRST,last=NEXT,names='x, y',
         authorize=False,annotated=False,goal=None):
    return dict(name=name,intent=intent,code=code,status=status,reason=reason,
                first=first,last=last,names=names,authorize=authorize,annotated=annotated,goal=goal)

# Goal labels are for reporting only. Identical swap proposals are evaluated with different explicit intent.
CASES=[
    case('omitted',None,PRIOR,'current'),
    case('omitted-intentional-swap',None,SWAP,'current',goal='swap'),
    case('auto-equivalent','auto','api(second=y, first=x)','eligible'),
    case('repeat-equivalent','repeat',PRIOR,'eligible'),
    case('auto-unintentional-swap','auto',SWAP,'eligible',CONFLICT,goal='retain'),
    case('repeat-unintentional-swap','repeat',SWAP,'eligible',CONFLICT,goal='retain'),
    case('auto-intentional-swap','auto',SWAP,'eligible',CONFLICT,goal='swap'),
    case('adapt-intentional-swap','adapt',SWAP,'current',goal='swap'),
    case('adapt-unintentional-swap','adapt',SWAP,'current',goal='retain'),
    case('new-variables','auto','api(first=part, second=rest)','current',names='part, rest'),
    case('reordered-header','repeat',SWAP,'current',names='y, x',goal='swap'),
    case('annotated-second-owner','auto',SWAP,'current',names='y, x',annotated=True,goal='swap'),
    case('annotated-second-owner-repeat','repeat',SWAP,'current',names='y, x',annotated=True,goal='swap'),
    case('changed-declaration','auto','api(start=x, second=y)','changed',last=CHANGED),
    case('independently-authorized','auto',PRIOR,'current',first=DUPLICATE,authorize=True),
    case('declined-without-grant','auto',PRIOR,None,'NO_EVIDENCE',first=DUPLICATE),
    case('unresolved-on-receipt','auto',PRIOR,None,'NO_EVIDENCE',last=DUPLICATE),
    case('unbound-is-not-conflict','repeat','api(x, unknown=y)','eligible','UNBINDABLE_CALL'),
]

def prepare(folder):
    lookup={f'k{i:010d}':row for i,row in enumerate(CASES,1)}
    need(len({row['name'] for row in CASES})==len(CASES),'duplicate case')
    for key,c in lookup.items():
        for phase in ('s1','s2'):
            initial=phase=='s1'
            variables='x, y' if initial else c['names']
            selection=PRIOR if initial else '...'
            name='other' if c['annotated'] and not initial else 'adapt'
            annotation=' -> int' if c['annotated'] else ''
            marker='def marker(): pass\n' if c['annotated'] else ''
            template=f'# kairos: {key}\n{marker}def {name}(api, {variables}){annotation}:\n    return {selection}\n'
            path=folder/key
            put(path/phase/'policy.py',(c['first'] if initial else c['last']).encode())
            put(path/phase/'adapter.py',template.encode())
            data=dict(example=PRIOR,sourceId=KEY) if initial else dict(id=key,variables=variables.split(', '),placeholder='...')
            put(path/(phase+'.json'),dict(key=key,**data))
    return lookup

def driver(lookup,digest):
    for name,expected in PINS.items():
        need(sha((RESEARCH/name).read_bytes())==expected,'shared driver changed: '+name)
    spec=importlib.util.spec_from_file_location('release_smoke_support',RESEARCH/'replication/rep_desktop.py')
    host=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(host)
    raw_stage=host.stage
    def stage(root,materials,ids,phase,prior=None):
        entries,state=raw_stage(root,materials,ids,phase,prior)
        for item in entries:
            config=lookup[item['id']]
            if phase=='s1':item['authorizeCurrent']=config['authorize']
            else:item['intent']=config['intent']
        return entries,state
    # This private module instance is the only target of these test-specific bindings.
    host.stage=stage
    host.HERE=HERE
    host.LOCK=digest
    return host

def verify_pack(pack,digest):
    need(re.fullmatch('[a-f0-9]{64}',digest),'expected a 64-character VSIX SHA-256')
    host=driver({},digest)
    host.verify_pack(pack)
    meta=json.loads((pack/'extension/package.json').read_bytes())
    need((meta['publisher'],meta['name'],meta['version'])==('kairos-local','kairos-call-memory','0.2.4'),
         'wrong extension identity')
    need((pack/'extension/registration.cjs').is_file(),'missing persistent registration guard')

def inspect(key,event,code):
    packet=event['packet']
    need(event['id']==key and event['selected'] and event['lens']==bool(packet),'wrong selection or lens')
    if packet:
        source=KEY.replace('policy.py#',key+'/policy.py#')
        need(packet['sourceId']==source and packet['key']==key,'wrong source')
        if packet['status']=='eligible':
            need(not event['currentOnly'] and packet.get('example')==PRIOR and 'evidence' not in packet,'wrong prior')
        else:
            need('example' not in packet and packet['evidence']['sourceId']==source,'prior exposure')
    return {'id':key,'code':code}

def evaluate(c,a,b):
    expected=c['status']
    approval=c['authorize']
    refused=c['first']==DUPLICATE
    good=c['reason'] is None
    intended=c['goal']
    checks={
        'seed':a['selected'] and not a['applied'] and a['registered']==(not refused) and
               a.get('reason')==('AMBIGUOUS_SYMBOL' if refused else None),
        'authority':a['currentOnly']==b['currentOnly']==approval and b['registered']==(not refused),
        'intent':b['intent']==(c['intent'] or 'omitted'),
        'delivery':b['status']==expected and b['publications']==int(bool(expected)) and b['lens']==bool(expected),
        'mask':b['example']==(expected=='eligible') and b['signature']==(expected in ('current','changed')),
        'selection':b['selected'] and b['selectionValidated']==bool(expected),
        'proposal':b['checkedProposal']==sha(c['code'].encode()),
        'authorityCheck':b['apiChecked']==bool(expected) and b['callValidated']==good,
        'decision':b['guardDeclined']==(not good) and b['guardReason']==c['reason'] and b['applied']==good,
        'bytes':(b['fileDigest']!=b['docSha256'])==good,
    }
    return dict(test=c['name'],intent=b['intent'],packet=b['status'],lens=b['lens'],publications=b['publications'],
                registration=a.get('reason') or 'stored',currentOnly=b['currentOnly'],example=b['example'],
                signature=b['signature'],apiChecked=b['apiChecked'],applied=b['applied'],declined=b['guardDeclined'],
                why=b['guardReason'],scriptedGoal=intended,
                correctSwapHeld=bool(intended=='swap' and b['guardReason']==CONFLICT),
                unwantedSwapAllowed=bool(intended=='retain' and b['applied']),
                checksFailed=[k for k,v in checks.items() if not v])

def smoke(args):
    need(__debug__,'assertions must be enabled')
    pack,work=args.pack.resolve(strict=True),args.work.absolute()
    digest=args.digest.lower()
    verify_pack(pack,digest)
    need(not work.exists() and work.resolve()==work and not work.is_relative_to(pack),'new isolated output required')
    if args.check_only:
        print('Verified staged package 0.2.4 and shared driver. No IDE process started.')
        return
    work.mkdir(parents=True)
    materials=work/'materials'
    choices=prepare(materials)
    host=driver(choices,digest)
    def seed(key,root,event):
        need(event['packet'] is None and not event['lens'],'seed exposure')
        return {'id':key}
    def receive(key,root,event):
        return inspect(key,event,choices[key]['code'])
    receipt=host.paired(work/'pair',pack,materials,list(choices),'guarded',seed,receive)
    seed_phase,active=receipt['seed'],receipt['receive']
    cases=[evaluate(c,a,b) for c,a,b in zip(CASES,seed_phase['events'],active['events'],strict=True)]
    pair=work/'pair'/'pair.json'
    details=dict(package=digest,driver={p:sha((HERE/p).read_bytes()) for p in ['preflight_desktop.py','guarded.cjs']},
       shared=PINS,pairSha256=sha(pair.read_bytes()),editor=active['version'],extension=active['extensionVersion'],
       production=active['production'] and active['installed'],appPids=[receipt[s]['appPid'] for s in ('seed','receive')],
       hostPids=[receipt[s]['pid'] for s in ('seed','receive')],sidecarPids=[receipt[s]['sidecarPid'] for s in ('seed','receive')],
       exits=all(x['hostExitObserved'] and x['sidecarExitObserved'] for x in receipt.values()),
       orderedExit=seed_phase['exitedNs']<active['startedNs'],publications=active['publications'],
       cases=cases,scope='generated controls; no model or human approval')
    put(work/'checks.json',details)
    failed=[x['test'] for x in cases if x['checksFailed']]
    need(not failed,'case mismatch: '+', '.join(failed))
    need(seed_phase['publications']==0 and active['publications']==sum(c['publications'] for c in cases)
         and details['exits'] and details['orderedExit'] and details['production'],'incomplete host evidence')
    print(json.dumps(dict(verified=len(cases),publications=details['publications'],package=digest,
                          applied=sum(c['applied'] for c in cases),
                          conflicts=sum(c['why']==CONFLICT for c in cases),
                          controllerStops=sum(c['why']=='NO_EVIDENCE' for c in cases),
                          checksSha256=sha((work/'checks.json').read_bytes()))))

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('pack',type=Path)
    parser.add_argument('work',type=Path)
    parser.add_argument('digest')
    parser.add_argument('--check-only',action='store_true')
    smoke(parser.parse_args())
