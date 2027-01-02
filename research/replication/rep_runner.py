"""Separate second study. Both editors and the original five arms use unmodified, pinned builds."""
import argparse,sys,time
from pathlib import Path
HERE=Path(__file__).resolve().parent
CORE=HERE.parent/'independent'
sys.path[:0]=[str(HERE),str(CORE)]
import rep_desktop
import runner as original
from runner import MODEL,BINS,MODELS,m4,provider,current,validate,desktop,ms,Engine,compact
from acquire import read,put,hfile,sha,check

ARMS=original.ARMS+['guarded']
FILES=['rep_runner.py','rep_desktop.py','guarded.cjs','acquire.py']+['../independent/'+f for f in original.FILES]
def ready(a):
    return dict(**{k:v for k,v in original.ready(a).items() if k!='runners'},guarded=rep_desktop.LOCK,
        runners={name:hfile(HERE/name) for name in FILES})

def envelope(arm,key,brief,historical,packet,recall,signature):
    if arm=='guarded':
        if packet and packet.get('status')=='current':
            check(packet['key']==key and not packet.get('example') and signature and
                  packet['evidence']==dict(sourceId='symbol:'+key+'/policy.py#'+brief['symbol'],
                                            signature=signature),'misbound_current')
            arm='current'
        else:arm='candidate'
    return original.envelope(arm,key,brief,historical,packet,recall,signature)

def run_pair(a,c,engine):
    if c['arm']!='guarded':
        return original.run_pair(a,c,engine)
    n=c['pair'];arm=c['arm'];client=c['client']
    home=a.run/('p%03d'%n)
    check(not home.exists(),'partial_pair_preserved')
    keylist=c['ids']
    dates=read(a.releases)
    seed={}
    measurements=home/'measurements'
    start=time.perf_counter()
    def remember(key,root,ob):
        stamp=dict(id=key,status='not_persisted',elapsedMs=0.)
        # The seed callback reads only the old selection and the current on-disk old fixture.
        initial=read(a.materials/key/'s1.json')
        check(ob['selectionSha256']==sha(initial['example'].encode()),'wrong_selection')
        check(not (ob['registered'] and ob['currentOnly']),'double_registration')
        stamp.update(status='stored' if ob['registered'] else 'current_only' if ob['currentOnly'] else 'declined',
                     reason=ob.get('reason'),elapsedMs=ob['registrationMs'])
        seed[key]=stamp
        put(measurements/(key+'.seed.json'),stamp)
        return {'id':key}
    def receive(key,root,ob):
        called=time.perf_counter(); history={};recall={}
        brief=read(a.materials/key/'s2.json')
        check(brief['key']==brief['id']==key and
            set(brief)=={'id','key','sourceId','targetVersion','symbol','repo','request','variables','intent','placeholder'},'unexpected_inputs')
        tick=time.perf_counter()
        check(ob['currentOnly']==(seed[key]['status']=='current_only'),'wrong_current_auth')
        retrieval=ms(tick)
        src=root/key/'policy.py'
        tick=time.perf_counter()
        signature,lines,text=current(src,brief['symbol'])
        current_ms=ms(tick)
        view=envelope(arm,key,brief,history,ob['packet'],recall,signature)
        marker=sha(compact([n,client,arm,c['hint'],c['seed'],key]))[:20]
        ticket=dict(key=key,marker=marker,docSha256=ob['docSha256'],sourceSha256=ob['sourceSha256'],
                    signature=signature,lines=lines,open=view)
        if not signature:ticket['signature']='unavailable'
        check(hfile(src)==ticket['sourceSha256'],'changed_before_command')
        tick=time.perf_counter()
        prep=engine.cold_start() if a.cold else None
        reset=ms(tick)
        trace=home/'actors'/key
        data=provider.episode(client,engine,c['seed'],ticket,root,trace,c['hint'])
        tick=time.perf_counter()
        check(hfile(src)==ticket['sourceSha256'],'changed_while_running')
        code,op,reason=validate(data['proposal'],brief,view.get('prior'),text)
        ensure_ms=ms(tick)
        cli=data['run']
        # Failures with no successful, acknowledged tool proposal cannot edit anything.
        # Model refusals/invalidities and unsuccessful invocations stay in the denominator.
        ok=cli['completed'] and data['error'] is None and data['stepNames']==cli['calls'] and len(data['events'])==len(cli['calls'])
        if not ok:code=None;reason='client_failure'
        if data['error'] in ('wrong_handoff','changed_receipt','changed_tool_arguments','wrong_read',
                'stale_editor','unexpected_auth','wrong_receipt','foreign_tool_receipt','duplicate_tool_receipt',
                'truncated_tool_receipt','wrong_route','wrong_model','tool_roster','wrong_namespace',
                'unexpected_opencode_tool','unexpected_codex_tool'):
            raise RuntimeError('integrity_failure')
        # A failed generation may already have consumed tokens. Never replace it
        # with a second model call or report unmetered consumption as a zero cost.
        metered=data['modelStarts']==len(data['turns'])
        failure=not data['turns'] or not metered or not ok
        if failure:
            ok=False
            code=None
            reason='unknown_usage' if not metered else 'client_failure'
        result=dict(key=key,arm=arm,client=client,seed=c['seed'],hint=c['hint'],write=seed[key],modelSetup=prep,
           metered=metered,clientFailure=failure,
           recall=recall,retrievalMs=retrieval,inspectionMs=current_ms,verifyMs=ensure_ms,cacheResetMs=reset,
           bootPayloadDigest=sha(compact(view)),session=marker,priorAvailable=bool(view.get('prior')),
           signatureAvailable=bool(view.get('signature')),lens=ob['lens'],currentResolved=bool(signature),
           operation=op,reason=reason,acceptedForEdit=bool(code),proposalSha256=sha(code.encode()) if code else None,
           actualCommand=ok,commandMs=cli['ms'],callbackMs=ms(called),actorDigest=hfile(trace/'result.json'))
        put(measurements/(key+'.json'),result)
        put(home/'progress.json.tmp',dict(done=keylist.index(key)+1))
        (home/'progress.json.tmp').replace(home/'progress.json')
        return dict(id=key,code=code)
    pair=rep_desktop.paired(home,a.guarded,a.materials,keylist,arm,remember,receive)
    check(all(pair[p]['hostExitObserved'] for p in ('seed','receive')),'real_restart')
    hashes={p.name:hfile(p) for p in sorted(measurements.glob('*.json'))}
    put(home/'complete.json',dict(pair=n,receipt=hfile(home/'pair.json'),measurements=hashes,wallMs=ms(start)))
    print('complete',n,client,arm,'hint',c['hint'],'tasks',len(keylist),'seconds',round(ms(start)/1000,1),flush=True)

def execute(a):
    check(__debug__,'assertions_required')
    desktop.verify_pack(a.pack)
    rep_desktop.verify_pack(a.guarded)
    m4._check_server(a.baseline)
    plan=read(a.plan)
    check(all(r['arm'] in ARMS and r['client'] in BINS and type(r['hint']) is bool for r in plan),'arm')
    check([r['pair'] for r in plan]==list(range(1,len(plan)+1)),'invalid_order')
    a.run.mkdir(parents=True,exist_ok=True)
    receipt=dict(**ready(a),cold=a.cold)
    put(a.run/'design.json',receipt)
    e=Engine(a.host,MODEL)
    try:
        if not a.cold:print('warm',e.warm(),flush=True)
        for c in plan:
            if (a.run/'pause').exists():break
            path=a.run/('p%03d'%c['pair'])
            if (path/'complete.json').exists():
                check(read(path/'complete.json')['receipt']==hfile(path/'pair.json'),'receipt_changed')
                continue
            if a.last and c['pair']>a.last:break
            check(ready(a)['runners']==receipt['runners'],'harness_changed')
            run_pair(a,c,e)
    finally:e.unload()
