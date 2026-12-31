"""Freeze first, run isolated production IDE pairs, seal the decisions, then score separately."""
from pathlib import Path
import argparse
import os
import sys
sys.path.insert(0,str(Path(__file__).resolve().parent))
import actions as a
from actions import need, digest, encode, parse, safe, put


def directory(path):
    need(path.is_dir() and path.resolve(strict=True)==path,'missing or linked run directory')
    return path


def identity(work):
    return {name:[folder.stat().st_dev,folder.stat().st_ino] for name in ('.','public','private')
            for folder in [directory(work/name)]}


def lock(plan):
    return {'schema':'guarded-history/1','actions':digest(encode(plan)),'order':a.ORDER,
            'submissions':a.SUBMITTED,'index':a.INDEX,'package':a.PACKAGE,
            'runners':a.RUNNERS,'methods':a.scripts()}


def prepare(args):
    full,material,pack=(p.resolve(strict=True) for p in (args.full,args.materials,args.pack))
    work=args.work.absolute()
    need(work.resolve()==work and work.parent.exists(),'require a real, existing parent directory')
    for src in (full,material,pack,a.ROOT.parent):
        need(not work.is_relative_to(src) and not src.is_relative_to(work),'overlapping experiment or project')
    pub=work/'public'
    if args.command=='freeze':
        need(not work.exists(),'fresh output directory required')
        limit=args.batch_size
    else:
        need(identity(work)==parse(safe(work,'identity.json')),'run identity changed')
        limit=parse(safe(pub,'actions.json'))['batchLimit']
    plan,codes,meta=a.project(full,material,pack,limit)
    seal=lock(plan)
    if args.command=='freeze':
        work.mkdir()
        pub.mkdir()
        (work/'private').mkdir()
        put(work/'identity.json',identity(work))
        put(pub/'actions.json',plan)
        put(pub/'lock.json',seal)
    else:
        need(safe(pub,'lock.json')==encode(seal) and safe(pub,'actions.json')==encode(plan),'action seal changed')
    return work,pub,plan,codes,meta


def context(observation,k,old):
    packet=observation['packet']
    need(observation['id']==k and observation['lens']==bool(packet),'context publication')
    if packet is None:
        return {'context':'none','priorDigest':None,'signatureDigest':None}
    status=packet['status']
    need(packet['key']==k and status in ('current','changed','eligible'),'context key')
    source=old['sourceId'].replace('policy.py#',k+'/policy.py#')
    need(packet['sourceId']==source,'wrong source')
    if status=='eligible':
        need(observation['registered'] and not observation['currentOnly'] and
             packet['example']==old['example'] and 'evidence' not in packet,'unauthorized example')
        return {'context':status,'priorDigest':digest(packet['example'].encode()),'signatureDigest':None}
    need('example' not in packet and packet['evidence']['sourceId']==source,'unexpected example')
    if observation['currentOnly']:
        need(status=='current','wrong fallback state')
    return {'context':status,'priorDigest':None,'signatureDigest':digest(packet['evidence']['signature'].encode())}


def validate_result(item,decision,unchanged):
    denied=item['guardDeclined']
    reason=item['guardReason']
    need(item['checkedProposal']==decision['callDigest'],'submitted code mismatch')
    need(item['selectionValidated']==(decision['context']!='none'),'selection validation')
    need(type(denied) is bool and item['applied']==item['callValidated']==(not denied),'editor gate')
    need((reason=='NO_EVIDENCE')==(decision['context']=='none'),'no-context attribution')
    need(reason!='ROLE_CONFLICT' or decision['context']=='eligible','unexposed conflict')
    if denied:
        need(reason in ('NO_EVIDENCE','ROLE_CONFLICT','UNBINDABLE_CALL','INVALID_CALL')
             and item['fileDigest']==unchanged and not item.get('proposalSha256'),'refusal bytes')
    else:
        need(reason is None and item['proposalSha256']==decision['callDigest']
             and item['fileDigest']==decision['fileDigest'],'saved bytes')


def capture(home,batch,number,codes,materials,meta):
    """Re-derive a public allowlist receipt from the completed private pair. No profile traversal."""
    pair_bytes=safe(home,'pair.json')
    pair=parse(pair_bytes)
    first,last=pair['seed'],pair['receive']
    ids=[v['id'] for v in batch]
    need(first['appPid']!=last['appPid'] and first['pid']!=last['pid'] and
         first['exitedNs']<last['startedNs'] and first['hostStart']<last['hostStart'] and
         first['revision']!=last['revision'],'unproven restart')
    for x,phase in [(first,'seed'),(last,'receive')]:
        need(x['phase']==phase and x['editor']=='Visual Studio Code' and x['extensionActive'] and
             x['trusted'] and x['automatic'] and x['production']==x['installed']==(phase=='receive')
             and x['extensionVersion']=='0.2.3' and x['exitCode']==0 and x['hostExitObserved'],'host identity')
        if x.get('sidecarPid'):
            need(x['sidecarExitObserved'] is True,'sidecar exit')
        need([e['id'] for e in x['events']]==ids,'event coverage')
    need(first.get('sidecarPid') and first['publications']==0,'unexpected seed')
    need(last['publications']==sum(x['lens'] for x in last['events']),'publication mismatch')
    output=[]
    for entry,x,y in zip(batch,first['events'],last['events'],strict=True):
        k=entry['id']; m=meta[k]
        code=codes[k,entry['fileDigest']]
        old=parse(safe(materials,k+'/s1.json',m['prior']))
        for phase,event in [('seed',x),('receive',y)]:
            need(parse(safe(home,phase+'/'+k+'.event.json'))==event,'event receipt changed')
            need(parse(safe(home,phase+'/'+k+'.response.json'))==
                 {'id':k,'code':code if phase=='receive' else None},'response mismatch')
        need(x['selected'] and not x['applied'] and x['selectionSha256']==digest(old['example'].encode())
             and x['sourceSha256']==m['old'] and x['docSha256']==x['fileDigest']==m['first'],'seed changed')
        need(y['selected'] and y['selectionSha256']==digest(b'...') and
             y['sourceSha256']==m['current'] and y['docSha256']==m['last'],'receive changed')
        need(y['currentOnly']==x['currentOnly'] and x['registered']==y['registered'] and
             not(x['currentOnly'] and x['registered']),'registration mismatch')
        request=parse(safe(home,'receive/'+k+'.request.json'))
        for field in ('registered','currentOnly','lens','docSha256','sourceSha256'):
            need(request[field]==y[field],'bridge mismatch')
        decision={**entry,**context(request,k,old),'callDigest':digest(code.encode()),
                  'registration':'stored' if x['registered'] else 'current_only' if x['currentOnly'] else 'declined',
                  'registrationReason':x.get('reason'),'applied':y['applied'],'reason':y['guardReason'],
                  'savedDigest':y['fileDigest'],'lens':y['lens'],'packetDigest':y.get('packetHash')}
        need(decision['registrationReason'] in (None,'INVALID_EXAMPLE','INVALID_SOURCE','AMBIGUOUS_SYMBOL',
             'UNSUPPORTED_SYMBOL','SYMBOL_NOT_FOUND','SOURCE_UNAVAILABLE','EXAMPLE_NOT_BINDABLE'),'unexpected enrollment')
        packet=request['packet']
        need(y['status']==(packet['status'] if packet else None),'status mismatch')
        need(y['packetHash']==(digest(json_bytes(packet)) if packet else None),'packet mismatch')
        need(y['example']==bool(decision['priorDigest']) and y['signature']==bool(decision['signatureDigest']),'evidence mismatch')
        validate_result(y,decision,m['last'])
        safe(home,'fixture/'+k+'/adapter.py',y['fileDigest'])
        safe(home,'fixture/'+k+'/policy.py',m['current'])
        output.append(decision)
    need(bool(last.get('sidecarPid'))==any(x['registration']!='declined' for x in output),'sidecar mismatch')
    return {'batch':number,'pairDigest':digest(pair_bytes),'editorVersion':last['version'],
            'extensionVersion':last['extensionVersion'],'productionReceive':True,'restartVerified':True,
            'hostExits':2,'sidecarExits':1+int(bool(last.get('sidecarPid'))),'publications':last['publications'],
            'rows':output}


def json_bytes(value):
    import json
    return json.dumps(value,ensure_ascii=False,separators=(',',':')).encode('utf8')


def one_batch(driver,home,batch,codes,materials,pack,meta):
    actions={r['id']:codes[r['id'],r['fileDigest']] for r in batch}
    need(len(actions)==len(batch),'one action per project per batch')
    def seed(k,root,event):
        need(k in actions and event['selected'] and event['packet'] is None and
             event['docSha256']==meta[k]['first'] and event['sourceSha256']==meta[k]['old'],'seed')
        return {'id':k}
    def receive(k,root,event):
        need(k in actions and event['docSha256']==meta[k]['last'] and
             event['sourceSha256']==meta[k]['current'],'receive')
        context(event,k,parse(safe(materials,k+'/s1.json',meta[k]['prior'])))
        # The original approved expression is fixed. No labels and no retry or automatic correction.
        return {'id':k,'code':actions[k]}
    driver.paired(home,pack,materials,list(actions),'guarded',seed,receive)


def main(args):
    if args.command=='verify':
        from report import verify
        return verify(args.public.resolve())
    work,pub,plan,codes,meta=prepare(args)
    batches=plan['batches']
    print('allocation',len(plan['slots']),'saved',sum(x['callDigest'] is not None for x in plan['slots']),
          'distinct',len(codes),'pairs',len(batches),'sha256',digest(encode(plan)),flush=True)
    if args.command=='freeze':
        return
    material,pack=args.materials.resolve(),args.pack.resolve()
    runner=None
    if args.command=='run':
        need(__debug__ and os.name=='nt','Windows with assertions required')
        sys.path.insert(0,str(a.ROOT/'replication'))
        import rep_desktop as runner
        need(runner.LOCK==a.PACKAGE and runner.HERE==a.ROOT/'replication','driver mismatch')
        need(args.last is None or 1<=args.last<=len(batches),'invalid stop batch')
    receipts=[]
    for i,batch in enumerate(batches,1):
        folder=work/'private'/f'b{i:03d}'
        path=pub/f'b{i:03d}.json'
        if runner and not folder.exists():
            need(not path.exists(),'missing private evidence')
            one_batch(runner,folder,batch,codes,material,pack,meta)
        directory(folder)
        need((folder/'pair.json').is_file(),'incomplete batch retained, no automatic retry')
        receipt=capture(folder,batch,i,codes,material,meta)
        if runner:
            put(path,receipt)
        need(safe(pub,path.name)==encode(receipt),'changed public receipt')
        receipts.append(digest(encode(receipt)))
        print('verified batch',i,'of',len(batches),flush=True)
        if runner and args.last==i and i<len(batches):
            return
    seal={'lock':digest(safe(pub,'lock.json')),'receipts':receipts}
    if runner:
        print('decision seal',put(pub/'decisions.json',seal),flush=True)
        return
    need(safe(pub,'decisions.json')==encode(seal),'seal before scoring')
    from report import score
    score(args.full.resolve(),material,pub,plan,codes)


if __name__=='__main__':
    cli=argparse.ArgumentParser(description=__doc__)
    sub=cli.add_subparsers(dest='command',required=True)
    for mode in ('freeze','run','score'):
        cmd=sub.add_parser(mode)
        for arg in ('full','materials','pack','work'):
            cmd.add_argument('--'+arg,type=Path,required=True)
        if mode=='freeze':cmd.add_argument('--batch-size',type=int,default=12)
        if mode=='run':cmd.add_argument('--last',type=int)
    sub.add_parser('verify').add_argument('--public',type=Path,required=True)
    main(cli.parse_args())
