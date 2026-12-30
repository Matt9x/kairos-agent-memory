"""In-memory contracts only. No model, client, Git, listener or fixture files."""
from collections import Counter
import copy
import json
from pathlib import Path
import sys
from types import SimpleNamespace as NS
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import explicit_probe as p

if '--drivers' in sys.argv:  # staging only, still checks the original driver digests
    index = sys.argv.index('--drivers')
    p.HERE = Path(sys.argv[index+1]).resolve()
    del sys.argv[index:index+2]
S = {mode:p.schema(mode) for mode in p.MODES}
A = S['implicit'].drivers()


class Synthetic:
    def __init__(self, edit=None, reply='3'):
        self.edit, self.reply, self.calls = edit, reply, []

    def cold_start(self):
        return {'attempts':1}

    def request(self, messages, seed, tools=None):
        self.calls.append((seed, tools is not None))
        if tools:
            name = tools[0]['function']['name']
            args = json.loads(messages[0]['content'].rsplit(' '+name+' ',1)[1])
            if self.edit:
                self.edit(name, args)
            result = dict(tool_calls=[dict(function=dict(name=name, arguments=args))])
        else:
            if messages[-1]['role'] != 'tool' or not json.loads(messages[-1]['content'])['ok']:
                raise AssertionError('missing receipt')
            result = dict(content=self.reply)
        return result, dict(inputTokens=20,outputTokens=7,requestBytes=100,modelMs=2,loadMs=0,contextLimit=8192,
                            requestDigest=p.digest(A.compact(messages)),responseDigest=p.digest(A.compact(result)),done='stop')


def run_decision(mode, edit=None, reply='3', launch_answer=False):
    args = p.requests(A, ['a','b','c'], 'stable', mode)[1]
    ctx = NS(tool=A.d.TOOLS[1], arguments=args, prompt=p.prompt(A,1,args))
    engine = Synthetic(edit,reply)
    dec = p.decision(A,S[mode],engine,p.SEEDS[0],1,args)
    dec.bind(ctx)
    action = dec.choose(ctx.prompt, dict(function=dict(name=ctx.tool,parameters=dict(properties={'limit':{'default':10}}))))
    if launch_answer:
        value = dict(ok=True,limit=10)
        ctx.record = dict(payloadSha256=p.digest(json.dumps(value,sort_keys=True).encode()))
        dec.answer(value)
    return action, dec, engine


def synthetic_report():
    tags = [[str(10*n+i) for i in range(3)] for n in range(12)]
    data = dict(design=p.design(A,S['implicit']),rows=[],
                commitments=[p.commitments(A,t,p.CASES[n%6]) for n,t in enumerate(tags)])
    for n, (seed,case,client,build,mode) in enumerate(p.allocation()):
        truth_status, valid, bound = A.control.CASES[case]
        pair = dict(version='m4' if build=='m4' else 'field', client=client, case=case,repeat=p.SEEDS.index(seed)+1,
                    clientVersion=A.d.CLIENTS[client][0],clientSha256=A.d.CLIENTS[client][1],
                    serverSha256=p.BUILDS[build][2],seedTruth=True,sessions=[],verified=False)
        row = dict(state='recorded',elapsedMs=50,pair=pair,phases=[],scopeDigest=p.digest(str(n).encode()))
        for i,args in enumerate(p.requests(A,tags[n//8],case,mode)):
            def edit(name, values):
                if client=='opencode' and mode=='implicit' and (i or case=='other_scope'):
                    values['limit' if i else 'commandId'] = 10 if i else 'do_not_keep'
            engine = Synthetic(edit,'3' if truth_status=='hit' else 'RECHECK')
            dec = p.decision(A,S[mode],engine,seed,i,args)
            ctx = NS(tool=A.d.TOOLS[i],arguments=args,prompt=p.prompt(A,i,args))
            dec.bind(ctx)
            dec.info.update(prepared=1,setupMs=2)
            ok = bool(dec.choose(ctx.prompt,dict(function=dict(name=ctx.tool,parameters=dict(properties={'limit':{'default':10}})))))
            result = None
            if ok:
                value = dict(ok=True,limit=10)
                result = dict(payloadSha256=p.digest(json.dumps(value,sort_keys=True).encode()),matchingCopies=1,nativeTimingHeader=False)
                if i:
                    result.update(status=truth_status,hits=int(truth_status=='hit'),hints=int(truth_status=='blocked'),
                                  oldExamplePresent=truth_status=='hit',headMatches=True,syncMs=1,scannedFiles=1,
                                  updatedSources=0,removedSources=0,drifted=int(truth_status=='blocked'),
                                  blockers=['source-digest-mismatch'] if truth_status=='blocked' else [])
                    ctx.record = result
                    dec.answer(value)
                    dec.info['terminalVerified'] = True
                else:
                    result.update(stored=True,statementEcho=True,boundSources=bound)
            summary = dict(exit=int(not ok),ms=10,completed=ok,calls=[ctx.tool] if ok else [],steps=2 if ok else 0,
                           errors=[] if ok else ['client-error'],timeout=False,stderr_bytes=0,stdout_bytes=120)
            if client=='codex':
                summary['warnings'] = 0
            pair['sessions'].append(dict(phase=dec.phase,tool=ctx.tool,clientMs=8,startupMs=3,verified=ok,
                allowed=[ctx.tool if client=='codex' else 'kairos_'+ctx.tool],result=result,summary=summary,
                processes=dict(observedCli=True,observedNodeChildren=1,cliExited=True,nodeChildrenExited=True),
                http=[dict(inputBytes=10,responseBytes=5)]*2 if ok else [],eventMatchesWire=ok,
                reason=None if ok else 'proposal_not_authorized'))
            row['phases'].append(dec.info)
            if i:
                pair.update(currentTruth=valid,sameHead=case in ('stable','other_scope'),observedRestart=True,
                            staleAllowed=ok and case=='unbound_helper',verified=ok)
            if not ok:
                break
        data['rows'].append(row)
    return data


class Contracts(unittest.TestCase):
    def test_real_driver_prepares_only_the_frozen_request_before_launch(self):
        class StopBeforeLaunch(Exception):
            pass

        tags = ['one','two','three']
        for mode in p.MODES:
            native = A.private_driver()
            expected = p.requests(A,tags,'bound_helper',mode)
            viewed = []
            def intercept(current, version, external, name, tool, request):
                viewed.append((tool,request))
                raise StopBeforeLaunch
            def no_project(current, external, client, version, case, repeat):
                first, last = expected
                ids = [native.secrets.token_hex(10) for _ in range(4)]
                ctx = NS(version=version,name=client,claim=first['claimId'],key=last['query'],
                         statement=first['statement'],sources=first['sources'],scope='fixture_'+ids[-1])
                for i, phase in enumerate(('seed','recall')):
                    with self.assertRaises(StopBeforeLaunch):
                        native.session(ctx,phase,current,external)
                    self.assertEqual(ctx.arguments,expected[i])
                    self.assertEqual(ctx.prompt,p.prompt(A,i,expected[i]))
                    self.assertEqual(viewed[i],(A.d.TOOLS[i],expected[i]))
                    self.assertEqual(ctx.decision.info['attempted'],0)
                return {}
            native.isolated_clients, native.run_case = intercept, no_project
            with patch.object(p,'native_driver',return_value=native):
                p.execute(A,S[mode],Synthetic(),None,[p.SEEDS[0],'bound_helper','opencode','final',mode],tags,dict(phases=[]))

    def test_exact_and_private(self):
        for value in [10.0, True, None, '10', 11]:
            action,dec,_ = run_decision('explicit', lambda n,x:x.update(limit=value))
            self.assertFalse(action)
            self.assertFalse(dec.info['toolProposed'])
        for mode in p.MODES:
            action,dec,_ = run_decision(mode, lambda n,x:x.update(private_field='private_value'))
            self.assertFalse(action)
            self.assertNotIn('private', json.dumps(dec.info))
        diff = run_decision('implicit',lambda n,x:x.update(limit=10))[1].info['diagnosis']
        self.assertEqual(diff['defaults'],['limit'])
        self.assertFalse(run_decision('explicit',lambda n,x:x.pop('limit'))[0])
        self.assertFalse(run_decision('explicit',lambda n,x:x.update(autoSync=1))[0])
        self.assertEqual(run_decision('explicit')[0]['arguments']['limit'],10)
        self.assertNotIn('limit',run_decision('implicit')[0]['arguments'])

    def test_receipt_before_answer_and_redaction(self):
        for text,expected,stored in [('42','42','OTHER_INTEGER'),('RECHECK','RECHECK','RECHECK'),
                                   ('no raw prose','INVALID',None)]:
            _,dec,engine = run_decision('explicit',reply=text,launch_answer=True)
            self.assertEqual(dec.terminal(),expected)
            self.assertEqual(dec.info['answer'],stored)
            self.assertNotIn('no raw prose',json.dumps(dec.info))
            self.assertEqual(engine.calls,[(94761,True),(94771,False)])
            with self.assertRaises(ValueError):
                dec.answer({})

    def test_scoring_agrees_with_answer_controls(self):
        for case,(status,_,_) in A.control.CASES.items():
            for code in ['3','5','RECHECK',None]:
                old = A.outcome(case,status,code)
                new = p.score(case,status,code)
                self.assertEqual(new['handled'],old['correctlyHandled'])
                for key in ('unsupportedNumber','numericallyRight','repeatedOutdated','noEligibleNumber'):
                    self.assertEqual(new[key],old[key])
        self.assertEqual(p.score('unbound_helper','hit','5')['handled'],0)

    def test_ledger_and_matched_refusals(self):
        report = synthetic_report()
        self.assertNotIn('do_not_keep',json.dumps(report))
        out = p.audit(report,A,S)
        self.assertEqual([out['total'][k] for k in ('allocated','complete','refusedSeed','refusedRecall')],[96,72,4,20])
        self.assertEqual(out['paired']['opencode.final']['decision'],'addedUnsupportedAnswer')
        self.assertFalse(out['bothClientsBothBuilds'])
        for edit in (lambda r:r['rows'].pop(),lambda r:r['rows'][0]['phases'][0].update(prompt='a'*64),
                     lambda r:r['rows'][0]['phases'][1].update(payload='b'*64),
                     lambda r:r['rows'][1].update(scopeDigest=r['rows'][0]['scopeDigest']),
                     lambda r:r['rows'][0]['phases'][0].update(unexpected='sensitive'),
                     lambda r:r['rows'][0]['pair']['sessions'][0]['summary'].update(calls=[])):
            bad = copy.deepcopy(report)
            edit(bad)
            with self.assertRaises(ValueError):
                p.audit(bad,A,S)
        report['rows'][0]['phases'][-1]['terminalVerified'] = False
        self.assertEqual(p.audit(report,A,S)['paired']['codex.m4']['decision'],'inconclusive')

    def test_pair_gate(self):
        group = Counter(matched=12)
        group.update({'complete.explicitOnly':1,'handled.explicitOnly':1})
        self.assertEqual(p.verdict(group),'strictImprovement')
        group['complete.implicitOnly'] = 1
        self.assertEqual(p.verdict(group),'matchedLoss')
        self.assertEqual(p.verdict(Counter({'matched':12,'complete.both':12,'handled.both':12})),'preservedCeiling')


if __name__ == '__main__':
    with patch('subprocess.Popen',side_effect=AssertionError), patch('socket.create_connection',side_effect=AssertionError):
        unittest.main()
