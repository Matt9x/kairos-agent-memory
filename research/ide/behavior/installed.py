"""Prepare immutable, local version inputs and run the *editor* experiment.

No library is imported from a workspace. Only the independent scorer loads the
installed target libraries. Model calls remain in the same verified local workers.
"""
from __future__ import annotations
from pathlib import Path
from importlib import metadata
import argparse
import base64
import collections
import hashlib
import json
import random
import sys

HERE=Path(__file__).resolve().parent
IDE=HERE.parent
sys.path.insert(0,str(IDE))
import cases, effects, recheck, vscode_lab as lab
from behavior import numeric, serialization, text
from collect import check, sha, load
PROBES={**numeric.CASES,**serialization.CASES,**text.CASES}
ORDER=HERE/'order.json'
ARMS=['push','mapped','no_context','mapped_plus']
BLOCKS=[(0,51103),(1,51103),(1,51104),(0,51104)]
FILES=['plan.md','installed.py','numeric.py','serialization.py','text.py','accept.py','score.py','review.py','../recheck.py',
       '../collect_effects.py','../collect.py']

def source(t):
    name=t['repo'].split('/')[-1]
    package=metadata.distribution(name)
    target=t['new']['path'].removeprefix('lib/').removeprefix('src/')
    files=[p for p in package.files if p.as_posix()==target]
    check(len(files)==1 and files[0].hash.mode=='sha256','source_unavailable')
    file=files[0]
    raw=file.locate().read_bytes()
    digest=base64.urlsafe_b64encode(hashlib.sha256(raw).digest()).decode().rstrip('=')
    check(digest==file.hash.value and len(raw)==file.size,'record_mismatch')
    return raw,dict(distribution=name,version=package.version,module=target,sha256=sha(raw))

def data(cache):
    rows=effects.roster(cache)
    manifest=[]
    materials={}
    contracts={}
    for key,row in rows.items():
        if row['parent'] not in PROBES:continue
        t=cases.TASKS[row['parent']]
        item=cases.material(row,cache)
        raw,pin=source(t)
        latest=raw.decode('utf-8-sig')
        check(pin['version']!=t['new']['tag'].lstrip('v'),'not_another_version')
        target=item['target']
        check(cases.verify(target,latest,target['newCall'])['passed'],'unsupported_reference')
        old_ok=cases.verify(t,latest,t['oldCall'])['passed']
        check(old_ok==(row['category']!='migration'),'status_changed')
        fn=cases.locate(raw,row['symbol'])
        params=recheck.parameters(fn,row['symbol'])
        pre,post=item['current'].decode().split('...')
        expected=recheck.destinations(target['newCall'],target['variables'],params)
        check(expected is not None,'unsupported_destination')
        contracts[key]=dict(prefix=pre,suffix=post,params=params,expected=expected,variables=target['variables'],
                            sourceSha256=pin['sha256'])
        item.update(new=raw,brief={**item['brief'],'targetVersion':pin['version']})
        materials[key]=item
        entry={k:v for k,v in row.items() if k not in ('oldLine','newLine')}
        manifest.append(dict(**entry,**pin,currentLine=fn.lineno,oldSha256=sha(item['old']),firstSha256=sha(item['first']),
                              currentSha256=sha(item['current']),briefSha256=sha(cases.encoded(item['brief']))))
    check(len(manifest)==len(PROBES)==len({r['repo'] for r in manifest})==16,'unexpected_cohort')
    check(collections.Counter(r['category'] for r in manifest)==dict(migration=8,transfer=3,body=5),'unexpected_strata')
    jobs=[]
    rng=random.Random(81042)
    for i,(index,seed) in enumerate(BLOCKS):
        for arm in ARMS[i:]+ARMS[:i]:
            ids=sorted(materials)
            rng.shuffle(ids)
            jobs.append(dict(pair=len(jobs)+1,arm=arm,ids=ids,model=effects.MODELS[index],seed=seed))
    return dict(cases=manifest,pairs=jobs),materials,contracts

def materialize(folder,materials):
    new=not folder.exists()
    if new:folder.mkdir(parents=True)
    for key,item in materials.items():
        for stage,source,adapter,metadata in [('s1','old','first','host'),('s2','new','current','brief')]:
            place=folder/key/stage
            if new:place.mkdir(parents=True)
            for dest,raw in [(place/'policy.py',item[source]),(place/'adapter.py',item[adapter]),
                             (folder/key/(stage+'.json'),cases.encoded(item[metadata]))]:
                if new:cases.write_file(dest,raw)
                check(dest.is_file() and not dest.is_symlink() and dest.read_bytes()==raw,'input_drift')

def checkin(ready,pack):
    pin=effects.pin(ready,pack)
    pin.update(experiment='installed-v1',runtimeOrder=sha(ORDER.read_bytes()),
               acceptance={k:sha((HERE/k).read_bytes()) for k in FILES})
    return pin

def mapping(home,pack,materials,job,host):
    lab.initialize(home,pack)
    config=[dict(id=key,arm=job['arm']) for key in job['ids']]
    start=lab.copy_stage(home,materials,config,'s1')
    a=lab.session(home,pack,'seed',start)
    current=lab.copy_stage(home,materials,config,'s2')
    # For the two mapping arms supply only the inputs of the shipped command.
    for e in current:
        e['task']={k:e['task'][k] for k in ('key','symbol','request','variables')}
        e['task']['intent']='adapt'
    lab.install(home,pack)
    b=lab.session(home,pack,'receive',current,observe=True,installed=True,
        inference=dict(model=job['model'],seed=job['seed'],port=load(host)['port']))
    check(a['exitedNs']<b['startedNs'] and b['production'] and a['appPid']!=b['appPid'] and a['pid']!=b['pid'],'restart')
    check(all(e['lens'] and e['format']=='map' for e in b['events']),'mapping_path')
    lab.put(home/'pair.json',dict(seed=a,receive=b))
    lab.put(home/'complete.json',dict(pair=job['pair'],receipt=sha((home/'pair.json').read_bytes())))

def execute(args):
    plan,materials,_=data(args.cache)
    check(load(ORDER)==plan,'roster')
    materialize(args.materials,materials)
    pin=checkin(load(args.host),args.pack)
    args.run.mkdir(exist_ok=True,parents=True)
    record=args.run/'design.json'
    if record.exists():check(load(record)==pin,'changed_design')
    else:lab.put(record,pin)
    model=None
    try:
        for job in plan['pairs']:
            folder=args.run/('pair-%02d'%job['pair'])
            if (args.run/'pause').exists():break
            if (folder/'complete.json').exists():
                check(load(folder/'complete.json')==dict(pair=job['pair'],receipt=sha((folder/'pair.json').read_bytes())),'receipt')
                continue
            check(not folder.exists(),'separate_incomplete_pair')
            if not model or model.model!=job['model']:
                if model:model.unload()
                model,_=effects.warm(args.host,job['model'])
            invoke=mapping if job['arm'].startswith('mapped') else effects.paired
            invoke(folder,args.pack,args.materials,job,args.host)
            print('complete',folder.name,'n',len(job['ids']),'arm',job['arm'],flush=True)
    finally:
        if model:model.unload()

if __name__=='__main__':
    check(__debug__,'verification_required')
    ap=argparse.ArgumentParser()
    for k in ['cache','materials','host','pack','run']:
        ap.add_argument('--'+k,required=k in ['cache','materials'],type=lambda p:Path(p).resolve())
    ap.add_argument('--freeze',action='store_true')
    args=ap.parse_args()
    if args.freeze:
        plan,inputs,_=data(args.cache)
        if ORDER.exists():check(plan==load(ORDER),'installed_source_drift')
        else:lab.put(ORDER,plan)
        materialize(args.materials,inputs)
        print('tasks',len(inputs),'order',sha(ORDER.read_bytes()))
    else:execute(args)
