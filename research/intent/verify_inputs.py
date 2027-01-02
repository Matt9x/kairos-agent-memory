"""Check the frozen direction pairs offline. Never import or execute a fixture."""
from __future__ import annotations

import argparse
import ast
from collections import Counter
import inspect
import os
import json
from pathlib import Path
import re
import sys
import warnings

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import acquire
import check_lock
import inventory
import materials as m
import roster
from acquire import read,check,sha,hfile,encode
from utility_oracle import verify
import recheck

EXPECTED={
    'acquisition.json':m.ACQUISITION,'roster.json':m.ROSTER,'wording.json':m.WORDING,
    'switched.json':m.SWITCHED,'source-plan.json':acquire.PLAN_SHA,
    'old-inventory.json':'029c57367622c541b4d8b60dcc4750866da07e1839d4ca97114ced39a6f227d5',
    'commit-bytes.json':'a4ec8f336b6764191bc3faf89e6d303a02ab9d834087c4166c95fc29851b749a',
    'material-index.json':'00e5039a110ee2de362133cf8f11030e4c36e6cc5bb1d1acdde8b3dcd9920d93',
    'dates.json':'76b4235e68e9f531676e62a4bc2a37cccedad91b1984b275fd75e10e1f6b5280',
    'definitions.json':'4f2580388578a436c73dffd64758f832aff1b226ddc3c93c7f1dd5581831d048',
    'review.json':'dc015407a599f9f2bc6f70b8fe2f150c1c5683094376b087c245531aaed7530a',
}
OLD='6c04da604fefe607a1786e7c144e1a4b6ced59bbc3644df7c5f0a9a3aaddf0a6'
KINDS={'pos':inspect.Parameter.POSITIONAL_ONLY,'both':inspect.Parameter.POSITIONAL_OR_KEYWORD,
       'kw':inspect.Parameter.KEYWORD_ONLY}


def signed(row):
    for era in ('old','new'):
        record=row[era]
        check(record['repo']==row['repo'] and re.fullmatch('[0-9a-f]{40}',record['commit']),'commit_identity')
        check(all(re.fullmatch('[0-9a-f]{64}',record[k]) for k in ('licenseSha256','archiveSha256')),'digest')
        check(record['license'] in ('MIT','ISC','BSD-2-Clause','BSD-3-Clause','Apache-2.0'),'notice')
        check(record['tag'] in {pattern.format(version=record['version'],version_=record['version'].replace('.','_'))
            for pattern in acquire.PLAN['tagPatterns']},'tag')
    x,y=row['old'],row['new']
    check(x['commit']!=y['commit'] and x['published']<y['published'] and
          tuple(map(int,x['version'].split('.')))<tuple(map(int,y['version'].split('.'))),'not_forward')
    check(x['published'][:10]<'2023-01-01' and y['published'][:10]<acquire.PLAN['cutoffs'][1],'window')


def independent_binding(text,variables,fields):
    """Build a signature solely from approved labels. Parse, bind and compare names, never eval."""
    signature=inspect.Signature([inspect.Parameter(n,KINDS[k],
        default=inspect.Parameter.empty if required else None) for n,k,required in fields])
    call=ast.parse(text,mode='eval').body
    check(isinstance(call,ast.Call) and isinstance(call.func,ast.Name) and call.func.id=='api','not_a_call')
    nodes=call.args+[kv.value for kv in call.keywords]
    check(all(isinstance(x,ast.Name) for x in nodes) and sorted(x.id for x in nodes)==sorted(variables),'arguments')
    keys={kv.arg:kv.value.id for kv in call.keywords}
    check(None not in keys and len(keys)==len(call.keywords),'keywords')
    result=signature.bind(*(x.id for x in call.args),**keys).arguments
    check(result==recheck.destinations(text,variables,fields),'binding_disagreement')
    return dict(result)


def raw_file(root,rel):
    path=root/rel
    check(path.is_file() and not path.is_symlink() and path.resolve(strict=True)==Path(os.path.abspath(path)),'nonregular_input')
    check(path.stat().st_size<=655360,'oversize')
    return path.read_bytes()


def audit_bytes(root,item,pair,notices=None):
    key=item['id']
    folder=root/key
    scene=m.make(item)
    declaration=[]
    claims=[]
    for era,phase,member,info in [('old','s1','first','host'),('new','s2','last','brief')]:
        pin=m.P[item['parent']][era]
        source=raw_file(folder,phase+'/policy.py')
        check(sha(source)==item[era+'Sha'],'wrong_module')
        check(raw_file(folder,phase+'/adapter.py')==scene[member] and
              raw_file(folder,phase+'.json')==encode(scene[info]),'wrong_staging')
        if notices is not None:
            check(sha(raw_file(notices,key+'/'+era+'.txt'))==pin['licenseSha256'],'wrong_notice')
        fn,=[r for r in inventory.symbols(source) if r['symbol']==item['symbol']]
        check(fn['params']==item[era+'Params'] and fn['line']==item[era+'Line'],'different_signature')
        declaration.append(fn)
        claims.append(source.decode('utf-8-sig'))
    check(declaration[0]['logic']!=declaration[1]['logic'] and
          declaration[0]['asyncDef']==declaration[1]['asyncDef'],'unchanged_function')
    check(item['oldForm'] in inventory.templates(item['oldParams']),'old_template')
    check(verify(m.task_for(item,True),claims[0],scene['host']['example'],era='old')['passed'],'old_reference')
    for row,opposite in ((item,pair),(pair,item)):
        task=m.task_for(row)
        check(verify(task,claims[1],m.make(row)['target'])['passed'],'positive_control')
        check(not verify(task,claims[1],m.make(opposite)['target'])['passed'],'negative_control')
        check(verify(task,claims[1],scene['host']['example'])['passed']==(row is item),'old_example_control')


def archives(base):
    check(hfile(base/'old-acquisition.json')==OLD and
          hfile(base/'acquisition.json')==m.ACQUISITION,'acquisition_cache')
    inventory.check_old(base/'inventory')
    review=read(HERE/'review.json')
    check(roster.selected(base/'shortlist.json',review)==read(HERE/'roster.json'),'selection_changed')
    for prior in read(base/'old-acquisition.json')['projects']:
        if not prior['accepted']:continue
        r=m.P.get(prior['index'],prior)
        check(prior['old']==r['old'],'old_snapshot_changed')
        for era in (('old','new') if 'new' in r else ('old',)):
            with inventory.archive(r,base/'archives',era) as z:
                check(acquire.legacy.notice(z).items()<=r[era].items(),'notice_mismatch')
    check(read(base/'proofs/manifest.json')==read(HERE/'commit-bytes.json'),'immutable_drift')


def audit(base=None,fixtures=None,notices=None):
    check(__debug__ and m.HERE==inventory.HERE==acquire.HERE==roster.HERE==HERE,'module_identity')
    check_lock.audit()
    for f,pin in EXPECTED.items():
        check(hfile(HERE/f)==pin,'changed_input:'+f)
    prior=read(HERE/'old-inventory.json')
    old={i['index'] for i in prior}
    manifest=read(HERE/'acquisition.json')
    check(manifest['plan']==acquire.PLAN_SHA,'plan_changed')
    for planned,row in zip(acquire.inputs(),manifest['projects'],strict=True):
        check(planned.items()<=row.items(),'identity')
        check((row['index'] in old)==(row['accepted'] or row['stage']=='new'),'old_eligibility')
        if row['accepted']:signed(row)
    keep,swap=m.catalog(),m.catalog('swap')
    dates=read(HERE/'dates.json')
    notes=read(HERE/'definitions.json')
    index=read(HERE/'material-index.json')
    check(set(keep)==set(dates)==set(notes) and list(keep)==[r['key'] for r in index],'material_order')
    check(set(read(HERE/'review.json')['rationale'])=={str(t['parent']) for t in keep.values()},'unjustified')
    if base:
        archives(base)
        fixtures=base/'tasks'
    if fixtures:
        check(hfile(fixtures/'index.json')==EXPECTED['material-index.json'],'staged_index')
    verified=[]
    shifted=Counter()
    fallback=[]
    for record in index:
        k=record['key']
        row,alternate=keep[k],swap[k]
        project=m.P[row['parent']]
        check(row['repo']==project['repo'],'repository')
        if project['old']['published'][:10]>=acquire.PLAN['cutoffs'][0]:fallback.append(row['parent'])
        check(dates[k]==dict(version=project['old']['version'],date=project['old']['published'][:10]),'wrong_date')
        check(row['id']=='k'+inventory.rank('task',row['repo'],row['oldPath'],row['symbol'])[:10],'unstable_id')
        check(inventory.alias(row['oldPath'])==inventory.alias(row['newPath']),'layout')
        initial,current=m.make(row),m.make(alternate)
        check(all(initial[f]==current[f] for f in ('first','last','host')) and
              {**initial['brief'],'request':current['brief']['request']}==current['brief'],'not_matched')
        variables=initial['brief']['variables']
        check(not set(re.findall(r'[a-zA-Z_]\w*',notes[k]))&set(variables),'gloss_contains_locals')
        old_call=initial['host']['example']
        before=row['wording']['prior']
        check(before==independent_binding(old_call,variables,row['oldParams'])
              ==independent_binding(old_call,variables,row['newParams']),'prior_changed')
        mappings=[independent_binding(r['target'],variables,row['newParams']) for r in (initial,current)]
        check(mappings==[before,alternate['wording']['roles']] and
              {n for n in before if before[n]!=mappings[1][n]}==set(row['swap']),'wrong_roles')
        order=m.request_names(row,before,row['wording']['request'])
        left,right=row['swap']
        shifted['first' if order.index(before[left])<order.index(before[right]) else 'second']+=1
        check(record==dict(key=k,category='repeat',oldClaim='compatible',first=sha(initial['first']),
              last=sha(initial['last']),prior=sha(encode(initial['host'])),brief=sha(encode(initial['brief'])),
              old=row['oldSha'],current=row['newSha']),'index_drift')
        verified.extend(m.proof(row,era) for era in ('old','new'))
        if fixtures:audit_bytes(fixtures,row,alternate,notices)
    check(verified==read(HERE/'commit-bytes.json'),'wrong_immutable_bytes')
    return dict(candidates=len(manifest['projects']),old=len(old),pairedSources=len(m.P),owners=len(keep),
                subjects=2*len(keep),publicSnapshots=len(verified),logicAndSentinelChecks=bool(fixtures),
                originalArchivesChecked=bool(base),mentionOrder=shifted,laterWindow=fallback)


if __name__=='__main__':
    p=argparse.ArgumentParser()
    t=p.add_mutually_exclusive_group()
    t.add_argument('--tasks',type=Path)
    t.add_argument('--base',type=Path)
    a=p.parse_args()
    with warnings.catch_warnings():
        warnings.simplefilter('ignore',SyntaxWarning)
        print(json.dumps(audit(a.base,a.tasks),sort_keys=True))
