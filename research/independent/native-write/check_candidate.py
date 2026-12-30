"""Separate V3 replay against the final integrated dist. Never used for M7 outcome estimates.

The deterministic run only repeats the six authorized, generated contracts.
With --model-host, request exactly one tool action per session from the pinned
local model. Only exact matches may be sent to the real client. A model that
omits or changes an argument is counted as a failed dispatch. The terminal
acknowledgment is scripted. Never retry a failed dispatch.
"""
import argparse, json, sys
from pathlib import Path
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
sys.path.insert(0,str(HERE.parent))
import native_write as native
from model_io import Engine,MODELS
from acquire import put,hfile,check,read
from verify_native import verify_pair,CASES
BUILD='9557eb99c9753b10fe842ca6cc7aaa04e6657068'
DIST='82fac7a6dbfdb115aee83b84732f3a6bd866550b99b52f3bec01de40033c9101'
V4='43b9889ca924fe8dbd70baa8480767ddf69bc03f'
V5='3f07a9701457c1ff7529f7b14b2f6cb7410f59a6'
BUILD_PINS={BUILD:DIST,V5:'931c2b44079d4a17f5a125f9cfa14536c0810d16fb0af7c5538e9c9e3b944466',
            V4:'63f359bc347ffdecd878ef5e81f5a2975a15e44a0ae69ad3e2cfb396865819ad'}
MODEL='qwen3:4b-instruct-2507-q8_0'
SEED=90641

def verify(data):
    check(data['serverBuild'] in BUILD_PINS and data['dist']==BUILD_PINS[data['serverBuild']] and
          data['script']==hfile(HERE/'native_write.py'),'wrong_candidate')
    records=data['records']
    check(len(records)==12 and {(r['pair']['client'],r['pair']['case']) for r in records}==
          {(k,v) for k in native.CLIENTS for v in CASES},'incomplete')
    summary=dict(pairs=12,passed=0,attemptedSessions=0,completedSessions=0,tokens=0,
                 oldWithoutHelper=0,casesWithVerifiedHit=0,blocked=0,otherScopeMiss=0,rejected=0)
    for r in records:
        p=r['pair'];s=p['sessions']
        check(p['version']=='field','build')
        if data['driver']=='pinned-local-tool-choice':
            check(len(r['attempts'])==len(s) and data['model']==MODEL and data['modelDigest']==MODELS[MODEL],'token_count')
            summary['tokens']+=sum(m['inputTokens']+m['outputTokens'] for m in r['attempts'])
        else:check(data['driver']=='fixed-protocol' and not r['attempts'] and p['verified'],'fixed_failed')
        summary['attemptedSessions']+=len(s)
        summary['completedSessions']+=sum(row['verified'] for row in s)
        for row in s:
            if row['verified']:
                check(row['eventMatchesWire'] and row['processes']['nodeChildrenExited'],'client')
                if row['phase']=='seed':check(row['result']['stored'] and row['result']['statementEcho'],'write')
            else:
                check(row['reason']=='proposal_not_authorized' and not row['summary']['calls'],'model_refusal')
                summary['rejected']+=1
        if p['verified']:
            verify_pair(p,p['client'])
            summary['passed']+=1
            result=s[1]['result']
            summary['oldWithoutHelper']+=p['staleAllowed']
            summary['casesWithVerifiedHit']+=result['status']=='hit'
            summary['blocked']+=result['status']=='blocked'
            summary['otherScopeMiss']+=result['status']=='miss'
    return summary

def run(args):
    check(not args.out.exists() and __debug__,'new_destination_required')
    model_mode=args.model_host is not None
    # The 'field' slot identifies the non-M4 fixture in this self-contained invocation.
    # Never accept an arbitrary build or change the digests in earlier evidence.
    build=V5 if args.v5 else V4 if args.v4 else BUILD
    native.TREES={**native.TREES,'field':BUILD_PINS[build]}
    data=dict(serverBuild=build,dist=BUILD_PINS[build],driver='pinned-local-tool-choice' if model_mode else 'fixed-protocol',
              script=hfile(HERE/'native_write.py'),records=[])
    engine=None
    if model_mode:
        engine=Engine(args.model_host,MODEL)
        data.update(model=MODEL,modelDigest=MODELS[MODEL],seed=SEED)
    try:
        if engine:engine.warm()
        for i,case in enumerate(native.CASES):
            for client in native.CLIENTS[::(-1 if i%2 else 1)]:
                attempts=[]
                def choose(prompt,tool):
                    check(tool['function']['name'] in native.TOOLS,'single_tool')
                    reply,used=engine.request([dict(role='user',content=prompt)],SEED+len(attempts),tools=[tool])
                    attempts.append(used)
                    calls=reply.get('tool_calls')
                    if not isinstance(calls,list) or len(calls)!=1 or used['done']!='stop':return {}
                    fn=calls[0].get('function') if isinstance(calls[0],dict) else None
                    if not isinstance(fn,dict):return {}
                    return dict(name=fn.get('name'),arguments=fn.get('arguments'))
                result=native.run_case(args.current,args.m4,client,'field',case,1,choose if engine else None)
                data['records'].append(dict(pair=result,attempts=attempts))
    finally:
        if engine:engine.unload()
    put(args.out,data)
    print(verify(data))

if __name__=='__main__':
    p=argparse.ArgumentParser()
    for opt in ('current','m4','out','model-host','verify'):
        p.add_argument('--'+opt,type=lambda s:Path(s).resolve())
    releases=p.add_mutually_exclusive_group()
    releases.add_argument('--v4',action='store_true')
    releases.add_argument('--v5',action='store_true')
    a=p.parse_args()
    if a.verify:print(verify(read(a.verify)))
    else:run(a)
