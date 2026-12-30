"""Two-session IDE + real native CLI + stdio MCP + local inference.

This runner cannot grade. It has no import of the answer key, scorer or inventory.
"""
from __future__ import annotations
import argparse, ast, collections, datetime, hashlib, importlib.util, json, os, re
from pathlib import Path
import shutil, subprocess, sys, tempfile, time, warnings
HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[1]
sys.path.insert(0,str(HERE))
from acquire import read,sha,hfile,put,check,Skip
from model_io import MODELS,Engine,ms,compact
import desktop, provider, m4

MODEL='qwen3:4b-instruct-2507-q8_0'
def own_module(filename,name):
    s=importlib.util.spec_from_file_location(name,filename)
    m=importlib.util.module_from_spec(s)
    s.loader.exec_module(m)
    return m
inspector=own_module(ROOT/'host-assets/inspect_call.py','inspector')
ARMS=['none','date','m4','candidate','current']
BINS=['codex','opencode']
FILES=['active-server.mjs','desktop.py','desktop.cjs','provider.py','m4.py','runner.py','model_io.py',
       'clients/codex_client.py','clients/opencode_client.py','clients/windows_job.py','acquire.py',
       '../ide/vscode_lab.py','../../host-assets/inspect_call.py']
def current(file,symbol):
    raw=file.read_bytes()
    text=raw.decode('utf-8-sig')
    with warnings.catch_warnings():
        warnings.simplefilter('ignore')
        try:
            fn,owner=inspector.locate(text,symbol.split('.'))
            fields=inspector.declaration(fn,owner)
            return inspector.signature(fields),[fn.lineno-1,min(fn.end_lineno,fn.lineno+11)],text
        except inspector.Rejected:return None,[0,1],text

def validate(proposal,brief,prior,text):
    """Only syntax, declared inputs and current binding. No task target mapping or correction."""
    if proposal is None:return None,'absent','no_action'
    op=proposal.get('action')
    if op not in ('write','reuse','abstain') or not isinstance(proposal.get('code'),str):return None,'invalid','invalid_action'
    if op=='abstain':return None,op,'abstain'
    code=proposal['code'].strip()
    if op=='reuse':
        if code or not prior:return None,op,'not_offered'
        code=prior
    if not code:return None,op,'empty'
    try:
        desktop.validate(code,brief['variables'])
        c=ast.parse(code,mode='eval').body
        if len(c.args)+len(c.keywords)!=len(brief['variables']):return None,op,'missing_inputs'
        with warnings.catch_warnings():
            warnings.simplefilter('ignore')
            check_call=inspector.inspect_call(dict(text=text,symbol=brief['symbol'],example=code))
        if check_call.get('projection') is None:return None,op,'unbound'
    except (SyntaxError,RuntimeError,ValueError,RecursionError,inspector.Rejected):
        return None,op,'invalid_expression'
    return code,op,'proposed'

def ready(a):
    return dict(model=MODEL,weights=MODELS[MODEL],ollama=read(a.host)['version'],
                candidate=desktop.LOCK,m4=m4.BASE_COMMIT,m4Dist=m4.DIST_SHA256,
                runners={k:hfile(HERE/k) for k in FILES},allocation=hfile(a.plan),
                releases=hfile(a.releases),materials=hfile(a.materials/'index.json'))

def envelope(arm,key,brief,historical,packet,recall,signature):
    view=dict(project=brief['repo'],target=brief['targetVersion'],callable=brief['symbol'],
              request=brief['request'],variables=brief['variables'],
              output='Use each listed local name exactly once in api(...). Do not add literals or substitute formal names for local variables.')
    if arm=='date':
        view.update(previousVersion=historical['version'],previousDate=historical['date'])
    if arm=='current' and signature:view['signature']=signature
    if arm=='m4':
        if recall['status']=='hit':view['prior']=recall['example']
        elif recall['status']=='blocked':view['status']='changed'
        else:view['status']='unavailable'
    if arm=='candidate':
        status=packet.get('status','unavailable') if packet else 'unavailable'
        view['status']=status
        if packet:
            check(packet['key']==key and (status=='eligible')==('example' in packet),'exposure')
            if status=='eligible':view['prior']=packet['example']
            if packet.get('evidence'):
                evidence=packet['evidence']
                check(evidence['sourceId']=='symbol:'+key+'/policy.py#'+brief['symbol'] and
                      evidence['signature']==signature,'wrong_signature')
                view['signature']=signature
    if arm in ('none','date'):check(not set(view)&{'signature','prior','status'},'unexpected_history')
    return view

def run_pair(a,c,engine):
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
        if arm=='m4':
            m=m4.remember(root,home/'baseline'/key/'m4.db',a.baseline,key,
                          initial['sourceId'].split('#')[1],initial['example'])
            check('example' in m and m.pop('example') is None,'write_response')
            check(m['status'] in ('stored','anchor_unavailable'),'m4_write_infrastructure')
            stamp.update(m)
        elif arm=='candidate':
            stamp.update(status='stored' if ob['registered'] else 'declined',reason=ob.get('reason'),
                         elapsedMs=ob['registrationMs'])
        elif arm=='date':
            tick=time.perf_counter()
            check(set(dates[key])=={'date','version'},'metadata')
            put(home/'dates'/(key+'.json'),dates[key])
            stamp.update(status='date_recorded',elapsedMs=ms(tick))
        seed[key]=stamp
        put(measurements/(key+'.seed.json'),stamp)
        return {'id':key}
    def receive(key,root,ob):
        called=time.perf_counter(); history={};recall={}
        brief=read(a.materials/key/'s2.json')
        check(brief['key']==brief['id']==key and
            set(brief)=={'id','key','sourceId','targetVersion','symbol','repo','request','variables','intent','placeholder'},'unexpected_inputs')
        tick=time.perf_counter()
        if arm=='m4':
            if seed[key]['status']=='stored':
                recall=m4.recall(root,home/'baseline'/key/'m4.db',a.baseline,key,brief['symbol'])
                check(recall['status'] in ('hit','blocked','miss'),'m4_read_infrastructure')
            else:recall=dict(status='unavailable',example=None,reason='write_unavailable',elapsedMs=0.)
        if arm=='date':history=read(home/'dates'/(key+'.json'))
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
        if arm=='m4':recall.pop('example',None)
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
    pair=desktop.paired(home,a.pack,a.materials,keylist,arm,remember,receive)
    check(all(pair[p]['hostExitObserved'] for p in ('seed','receive')),'real_restart')
    hashes={p.name:hfile(p) for p in sorted(measurements.glob('*.json'))}
    put(home/'complete.json',dict(pair=n,receipt=hfile(home/'pair.json'),measurements=hashes,wallMs=ms(start)))
    print('complete',n,client,arm,'hint',c['hint'],'tasks',len(keylist),'seconds',round(ms(start)/1000,1),flush=True)

def execute(a):
    check(__debug__,'assertions_required')
    desktop.verify_pack(a.pack)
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

if __name__=='__main__':
    p=argparse.ArgumentParser()
    for k in ('host','materials','plan','releases','pack','baseline','run'):
        p.add_argument('--'+k,type=lambda s:Path(s).resolve(),required=True)
    p.add_argument('--cold',action='store_true')
    p.add_argument('--last',type=int)
    execute(p.parse_args())
