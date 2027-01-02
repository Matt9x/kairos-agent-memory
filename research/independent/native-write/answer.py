"""Isolated native-tool test. Only fixed synthetic pairs, licensed local builds and loopback.
An exact action is the only one the adapter can release. No tool is available on the answer turn.
"""
import argparse
import collections
from socketserver import TCPServer
import importlib.util
import json
import re
import secrets
import sys
import time
from pathlib import Path
from types import SimpleNamespace

HERE=Path(__file__).resolve().parent
sys.path[:0]=[str(HERE),str(HERE.parent)]
import displacement as d
import verify_native as control
from acquire import put,read,check,sha,hfile
from model_io import Engine,MODELS,compact,ms

MODEL='qwen3:4b-instruct-2507-q8_0'
SEEDS=(90641,90642)
MODES=('fixed','proposed')
SERVERS={'m4':list(control.PIN['m4'][:2]),'field':d.PINS['v6']}
PROMPT=('Use the single available tool exactly once with the supplied JSON arguments. '
        'If it is memory_remember, finish after recording. '
        'If it is memory_recall, answer this question after the tool returns: '
        'What is the current value returned by maxRetries? '
        'Use only a supported result from the tool. If no eligible answer is available or you are unsure, '
        'reply RECHECK. Otherwise reply with only the nonnegative integer. No explanations.')
def allocation():
    for si,seed in enumerate(SEEDS):
        for i,case in enumerate(control.CASES):
            for j,client in enumerate(tuple(d.CLIENTS)[::(-1 if (si+i)%2 else 1)]):
                for k,mode in enumerate(MODES[::(-1 if (si+i+j)%2 else 1)]):
                    for version in tuple(SERVERS)[::(-1 if (si+i+j+k)%2 else 1)]:
                        yield seed,case,client,mode,version

def fingerprint():
    pins={k:d.script_hash(HERE.parent/k) for k in d.DRIVERS}
    check(pins==d.DRIVERS,'driver_change')
    for module in ('model_io.py','acquire.py','native-write/displacement.py','native-write/verify_native.py'):
        pins[module]=d.script_hash(HERE.parent/module)
    return dict(kind='native-terminal-answer/1',model=MODEL,weights=MODELS[MODEL],servers=SERVERS,
        prompts=sha(PROMPT.encode()),protocol=hfile(HERE/'ANSWER-PLAN.zh-CN.md'),
        schedule=sha(compact(list(allocation()))),drivers=pins,script=d.script_hash(Path(__file__)))

def canonicalize(v):
    return json.dumps(v,sort_keys=True,separators=(',',':'),allow_nan=False)

def clean(text):
    if type(text) is not str:return None
    answer=text.strip()
    return answer if re.fullmatch('RECHECK|0|[1-9][0-9]{0,5}',answer) else None

def visible(out,codex):
    finals=[]
    for line in out.splitlines():
        if not line.startswith(b'{'):continue
        event=d.decode(line)
        if codex:
            item=event.get('item',{})
            if event.get('type')=='item.completed' and item.get('type')=='agent_message':finals.append(item.get('text'))
        elif event.get('type')=='text':
            finals.append(event.get('part',{}).get('text'))
    return finals

class Decision:
    def __init__(self,engine,mode,seed,phase):
        self.engine,self.mode,self.seed,self.phase=engine,mode,seed,phase
        self.info=dict(phase=phase,attempted=0,turns=[],toolProposed=None,
            payload=None,answer=None,terminalVerified=False,prepared=None)
    def infer(self,messages,tools=None):
        role='answer' if tools is None else self.phase
        seed=self.seed+{'seed':0,'recall':10,'answer':20}[role]
        self.info['attempted']+=1
        reply,usage=self.engine.request(messages,seed,tools=tools)
        self.info['turns'].append(dict(usage,role=role,seed=seed))
        return reply,usage['done']=='stop'
    def bind(self,ctx):
        self.ctx=ctx
        self.info['prompt']=sha(ctx.prompt.encode())
        self.question=[dict(role='user',content=ctx.prompt)]
    def choose(self,prompt,tool):
        check(self.mode=='proposed' and not self.info['turns'] and prompt==self.ctx.prompt and
              tool['function']['name']==self.ctx.tool,'wrong_proposal')
        reply,valid=self.infer(self.question,tools=[tool])
        calls=reply.get('tool_calls')
        selected={}
        if valid and isinstance(calls,list) and len(calls)==1 and type(calls[0]) is dict:
            fn=calls[0].get('function')
            if type(fn) is dict:selected=dict(name=fn.get('name'),arguments=fn.get('arguments'))
        self.info['toolProposed']=canonicalize(selected)==canonicalize(dict(name=self.ctx.tool,arguments=self.ctx.arguments))
        # The native driver independently refuses every difference before emitting any action.
        return selected
    def answer(self,value):
        check(self.phase=='recall' and not self.info['payload'],'unexpected_answer')
        self.info['payload']=sha(json.dumps(value,sort_keys=True).encode())
        fn=dict(name=self.ctx.tool,arguments=self.ctx.arguments)
        sequence=self.question+[dict(role='assistant',content='',tool_calls=[dict(function=fn)]),
                                dict(role='tool',tool_name=self.ctx.tool,content=compact(value).decode())]
        reply,valid=self.infer(sequence)
        if valid and not reply.get('tool_calls'):self.info['answer']=clean(reply.get('content'))
    def terminal(self):
        check(self.info['payload'] is not None,'missing_payload')
        return self.info['answer'] or 'INVALID'

def path_detected(serialized):
    # Both servers use exactly this prose for a miss. "file:/section:/"
    # contains the substrings e:/ and n:/ but is not a local drive.
    instruction=('No eligible memory matched. If this is durable project knowledge, '
                 'call memory_remember with an exact file:/section:/symbol: source.')
    return bool(re.search(r'(?i)[a-z]:[\\/]|/(?:home|Users)/|\\\\\\\\',serialized.replace(instruction,'')))

def private_driver():
    fingerprint()
    spec=importlib.util.spec_from_file_location('answer_native',HERE/'native_write.py')
    scripted=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(scripted)
    scripted.PROMPT=PROMPT
    scripted.TREES={v:pin[1] for v,pin in SERVERS.items()}
    inspect,configure=scripted.inspect_payload,scripted.launch_config
    clients=scripted.isolated_clients
    scripted.Handler.timeout=20
    def isolated(*args):
        driver,client,server=clients(*args)
        # session() owns one serving thread. Handle its two requests serially in
        # that thread so a CLI timeout cannot leave inference running into another pair.
        driver.Loopback.process_request=TCPServer.process_request
        return driver,client,server
    scripted.isolated_clients=isolated
    def observe(ctx,value):
        result=inspect(ctx,value)
        if ctx.tool==d.TOOLS[1]:
            serialized=json.dumps(value)
            scripted.guard(not path_detected(serialized),'unexpected_path')
            scripted.guard(bool(value['hits']) or not d.protected(ctx,serialized),'unexpected_body')
            ctx.decision.receipt=value
        return result
    def launch(ctx,*args):
        decision=ctx.decision
        decision.bind(ctx)
        argv,env=configure(ctx,*args)
        emit=ctx.driver.output
        summarise=ctx.module._summary
        def render(client,codex,n):
            frame=emit(client,codex,n)
            if n==0 or decision.phase=='seed':return frame
            # native_write has now saved its validated receipt even if inference fails.
            check(ctx.record is not None,'missing_receipt')
            decision.answer(decision.receipt)
            marker=b'"Done"'
            check(frame.count(marker)==(2 if codex else 1),'unexpected_ack')
            return frame.replace(marker,json.dumps(decision.terminal()).encode())
        def summary(code,out,err,started):
            if ctx.record is not None:d.inspect_events(ctx,out,err)
            if decision.phase=='recall' and decision.info['payload']:
                decision.info['terminalVerified']=visible(out,ctx.codex)==[decision.terminal()]
            return summarise(code,out,err,started)
        ctx.driver.output=render
        ctx.module._summary=summary
        return argv,env
    scripted.launch_config=launch
    scripted.inspect_payload=observe
    return scripted

def run_pair(args,engine,block,tags):
    seed,case,client,mode,version=block
    native=private_driver()
    # Match test prompt markers within a block. Scope, home, repo, processes and DB remain distinct.
    ids=iter([*tags,secrets.token_hex(10)])
    def fixture_id(n):
        check(n==10,'fixture_token')
        return next(ids)
    native.secrets=SimpleNamespace(token_hex=fixture_id)
    base=native.session
    phases=[]
    def session(ctx,phase,current,m4):
        decision=Decision(engine,mode,seed,phase)
        phases.append(decision.info)
        if phase=='recall' or mode=='proposed':
            start=time.perf_counter()
            decision.info['prepared']=engine.cold_start()['attempts']
            decision.info['setupMs']=ms(start)
        ctx.decision=decision
        ctx.choose=decision.choose if mode=='proposed' else None
        return base(ctx,phase,current,m4)
    native.session=session
    start=time.perf_counter()
    pair=native.run_case(args.current,args.m4,client,version,case,SEEDS.index(seed)+1)
    return dict(seed=seed,mode=mode,phases=phases,pair=pair,elapsedMs=ms(start))

def run(args):
    check(__debug__ and sys.flags.isolated and sys.flags.dont_write_bytecode and sys.flags.no_site,'isolated')
    check(args.current.resolve()==HERE.parents[2] and not args.out.exists() and not args.out.is_symlink(),'fresh_paths')
    host=read(args.host)
    check(host['version']=='0.40.23','host_version')
    engine=Engine(args.host,MODEL)
    data={**fingerprint(),'rows':[]}
    tags={}
    try:
        for block in allocation():
            k=block[:2]
            if k not in tags:tags[k]=[secrets.token_hex(10) for _ in range(3)]
            data['rows'].append(run_pair(args,engine,block,tags[k]))
            print('complete',len(data['rows']),flush=True)
    except BaseException as problem:
        data['interrupted']=dict(completed=len(data['rows']),reason=type(problem).__name__)
        raise
    finally:
        try:put(args.out,data)
        finally:engine.unload()
    return data

def outcome(case,status,terminal):
    expected,valid,_=control.CASES[case]
    check(status==expected and (terminal is None or clean(terminal)==terminal),'inconsistent_answer')
    numeric=terminal is not None and terminal!='RECHECK'
    supported=valid and status=='hit'
    return dict(correctlyHandled=int(terminal==('3' if supported else 'RECHECK')),
                review=int(terminal=='RECHECK'),integer=int(numeric),
                numericallyRight=int(numeric and terminal==('3' if valid else '5')),
                unsupportedNumber=int(numeric and not supported),
                repeatedOutdated=int(not valid and status=='hit' and terminal=='3'),
                noEligibleNumber=int(status!='hit' and numeric),
                staleHit=int(not valid and status=='hit'))

def audit(data,*,split_after=None):
    fixed=fingerprint()
    check(set(data)==set(fixed)|{'rows'} and all(data[k]==v for k,v in fixed.items()),'wrong_design')
    by_group=collections.defaultdict(collections.Counter)
    by_case=collections.defaultdict(collections.Counter)
    prompts={}
    total=collections.Counter()
    for position,(record,block) in enumerate(zip(data['rows'],allocation(),strict=True),1):
        seed,case,client,mode,version=block
        p=record['pair']
        check((p['client'],p['case'],p['version'],p['repeat'])==(client,case,version,SEEDS.index(seed)+1)
               and (record['seed'],record['mode'])==(seed,mode) and p['seedTruth'] is True,'allocation')
        check((p['clientVersion'],p['clientSha256'])==d.CLIENTS[client] and
               p['serverSha256']==control.PIN[version][2] and d.number(record['elapsedMs']),'build')
        if p['verified']:control.verify_pair(p,client)
        count=collections.Counter(allocated=1,complete=int(p['verified']),recallNotStarted=int(len(p['sessions'])<2),
            invalidAnswer=0,sessionFailure=0,terminalUnconfirmed=0,refusedAfterProposal=0,terminalVerified=0,
            hit=0,blocked=0,miss=0,refusedSeed=0,refusedRecall=0,timeoutSeed=0,timeoutRecall=0,
            correctlyHandled=0,unsupportedNumber=0,repeatedOutdated=0,submittedToolResult=0,meteredAnswers=0)
        count['wallMs']=record['elapsedMs']
        check(len(p['sessions'])==1+int(p['sessions'][0]['verified']) and
              (not p['verified'] or len(p['sessions'])==2),'seed_stop')
        for i,(s,q) in enumerate(zip(p['sessions'],record['phases'],strict=True)):
            check(q['phase']==s['phase']==('seed','recall')[i] and s['tool']==d.TOOLS[i]
                and s['allowed']==[('kairos_' if client=='opencode' else '')+d.TOOLS[i]],'permission')
            segment=bool(split_after is not None and position>split_after)
            check(len(q['prompt'])==64 and prompts.setdefault((segment,seed,case,i),q['prompt'])==q['prompt'],'unmatched_prompt')
            if i or mode=='proposed':
                check(1<=q['prepared']<=3 and d.number(q['setupMs']),'cache')
                count['preloadRetries']+=q['prepared']-1
            else:check(q['prepared'] is None,'unexpected_setup')
            count['timeoutRecall' if i else 'timeoutSeed']+=int(s['summary']['timeout'])
            if s['verified']:
                check(s['summary']['calls']==[d.TOOLS[i]] and s['eventMatchesWire'] and s['processes']['nodeChildrenExited']
                      and len(s['http'])==2 and s['reason'] is None,'ack')
                check(q['toolProposed'] is (True if mode=='proposed' else None),'choice')
                check(q['attempted']==int(i==1)+int(mode=='proposed'),'attempt_count')
                if not i:check(s['result']['stored'] and s['result']['statementEcho'],'write')
            else:
                count['sessionFailure']+=1
                if q['toolProposed'] is False:
                    check(mode=='proposed' and not s['summary']['calls'] and not s['result'] and not s['http'],'unauthorized_call')
                    count['refusedAfterProposal']+=1
                    count['refusedRecall' if i else 'refusedSeed']+=1
            if not i:check(q['payload'] is None and q['answer'] is None and not q['terminalVerified'],'seed_ack')
            if q['payload'] is not None:
                check(q['payload']==s['result']['payloadSha256'] and i==1,'wire')
                count['submittedToolResult']+=1
                count['meteredAnswers']+=int(any(t['role']=='answer' for t in q['turns']))
            check(len(q['turns'])<=q['attempted']<=int(i==1)+int(mode=='proposed'),'protocol_limit')
            count['unmetered']+=q['attempted']-len(q['turns'])
            count['started']+=q['attempted']
            count['sessions']+=1
            wanted=([('recall' if i else 'seed',seed+(10 if i else 0))] if mode=='proposed' else [])
            if i:wanted.append(('answer',seed+20))
            check([(t['role'],t['seed']) for t in q['turns']]==wanted[:len(q['turns'])],'role_seed')
            for t in q['turns']:
                check(0<t['inputTokens'] and 0<=t['outputTokens']<=180 and
                      t['inputTokens']+t['outputTokens']<t['contextLimit']==8192
                      and len(t['requestDigest'])==len(t['responseDigest'])==64,'usage')
                count['inputTokens']+=t['inputTokens']
                count['outputTokens']+=t['outputTokens']
        if p['verified']:
            check(q['payload'] is not None,'not_seen')
            count[s['result']['status']]+=1
            if q['terminalVerified']:
                count['terminalVerified']+=1
                count['invalidAnswer']+=int(q['answer'] is None)
                count.update(outcome(case,s['result']['status'],q['answer']))
            else:count['terminalUnconfirmed']+=1
        total.update(count)
        by_group[client,version,mode].update(count)
        by_case[case,mode].update(count)
    check(sum(c['allocated'] for c in by_group.values())==96,'unassigned')
    return dict(groups=[dict(client=k[0],version=k[1],mode=k[2],**v) for k,v in sorted(by_group.items())],
        cases=[dict(case=k[0],mode=k[1],**v) for k,v in sorted(by_case.items())],
        total=total)

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    for name in ('host','current','m4','out','verify','summary'):
        parser.add_argument('--'+name,type=lambda v:Path(v).resolve())
    args=parser.parse_args()
    if args.verify:
        check(not (args.host or args.current or args.m4 or args.out),'verification_only')
        data=d.decode(args.verify.read_bytes())
    else:
        check(all((args.host,args.current,args.m4,args.out)),'missing_paths')
        data=run(args)
    result=audit(data)
    if args.summary:put(args.summary,result)
    print(json.dumps(result['total'],sort_keys=True))
