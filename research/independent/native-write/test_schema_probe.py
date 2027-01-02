"""Synthetic inputs only. No model, native client, socket or Git."""
import copy
import json
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import schema_probe as s

ARGS = [dict(statement='fixed', claimId='demo', policy='grounded', sources=['synthetic']),
        dict(query='fixed', autoSync=True)]


def propose(args, i=1, name=None, end='stop'):
    reply = dict(tool_calls=[dict(function=dict(name=name or s.TOOLS[i], arguments=args))])
    return s.classify(reply, end, i, ARGS[i], {'limit':{'default':10}})


def rows():
    result = []
    for seed, case, client, mode in s.allocation():
        phases = []
        for i in range(2):
            refused = mode == 'base' and client == 'opencode' and (case == 'stable' or i == 1)
            report, _ = propose(ARGS[i] | ({'limit':10} if refused else {}), i)
            h = 'a'*64
            ok = not refused
            phases.append(dict(phase=('seed','recall')[i], seed=seed+10*i, attempted=True,
                prompt=s.sha(mode.encode()), action=h, ordered=h, schema=h, parameters=h, description=h,
                shape=dict(exposed=sorted(s.KNOWN[i]), required=[], defaults=['limit'] if i else [], unknownCount=0),
                prepared=1, setupMs=1, payload=h if ok and i else None, terminalVerified=bool(ok and i),
                state='refused' if refused else 'verified', calls=int(ok), replies=2*int(ok), receipt=ok,
                event=ok, processes=dict(observedCli=True, observedNodeChildren=1, cliExited=True, nodeChildrenExited=True),
                clientMs=10, startupMs=2, diagnosis=report,
                usage=dict(inputTokens=30, outputTokens=20, contextLimit=8192, requestBytes=512,
                           requestDigest=h, modelMs=1, loadMs=0)))
            if refused:
                break
        result.append(dict(phases=phases, state='incomplete' if refused else 'complete',
                           restart=True if len(phases) == 2 else None))
    return dict(design=s.design(), rows=result)


class Probe(unittest.TestCase):
    def test_only_exact_typed_object(self):
        args = dict(autoSync=True, query='fixed')
        report, action = propose(args)
        self.assertIs(action['arguments'], args)
        self.assertFalse(report['issues'])
        for wrong in [dict(query='fixed'), dict(query='fixed', autoSync=1), args | {'query':'changed'},
                      args | {'limit':10}, json.dumps(args), None, []]:
            self.assertEqual(propose(wrong)[1], {})
        self.assertEqual(propose(json.dumps(args))[0]['issues'], ['nonObject','encodedEquivalent'])
        self.assertEqual(propose(args, end='length')[0]['issues'], ['truncated'])
        self.assertEqual(propose(args, name='kairos_memory_recall')[0]['issues'], ['nativeAlias'])
        self.assertEqual(propose(args, name='other')[0]['issues'], ['wrongName'])

    def test_redaction_and_cooccurrence(self):
        diff, action = propose(dict(query=5, limit=10, hidden_field='hidden_value', opaque_key=None))
        self.assertFalse(action)
        self.assertEqual(diff['issues'], ['extra', 'missing', 'type'])
        self.assertEqual(diff['unknown'], {'string':1, 'null':1})
        self.assertEqual(diff['defaults'], ['limit'])
        self.assertNotRegex(str(diff), 'hidden|opaque|fixed')
        for calls in ([], [None], [{},{}], 'private'):
            report, action = s.classify(dict(tool_calls=calls), 'stop', 1, ARGS[1], {})
            self.assertTrue(report['issues'])
            self.assertFalse(action)

    def test_no_tool_rewrite_or_second_inference(self):
        tool = dict(function=dict(name=s.TOOLS[1], description='only', parameters={
            'properties':{'query':{},'limit':{'default':10},'unknown_field':{}},'required':['query']}))
        calls = []
        def request(messages, seed, tools):
            calls.append((messages,seed,tools))
            usage = dict(inputTokens=20,outputTokens=7,contextLimit=8192,requestBytes=30,requestDigest='a'*64,
                         modelMs=2,loadMs=0,done='stop')
            return dict(tool_calls=[dict(function=dict(name=s.TOOLS[1],arguments=ARGS[1]))]),usage
        dec = s.Proposal(SimpleNamespace(request=request), s.SEEDS[0], 1)
        dec.bind(SimpleNamespace(tool=s.TOOLS[1], arguments=ARGS[1], prompt='copy'))
        self.assertEqual(dec.choose('copy',tool)['arguments'],ARGS[1])
        dec.answer({'synthetic':True})
        self.assertIs(calls[0][2][0],tool)
        self.assertEqual(calls[0][1],s.SEEDS[0]+10)
        self.assertEqual(dec.terminal(),'Done')
        with self.assertRaises(ValueError):
            dec.choose('copy',tool)
        self.assertEqual(len(calls),1)
        self.assertEqual(dec.info['shape'],dict(exposed=['limit','query'],required=['query'],defaults=['limit'],unknownCount=1))
        self.assertNotIn('unknown_field',json.dumps(dec.info))

    def test_matched_denominators(self):
        report = rows()
        summary = s.audit(report)
        self.assertEqual(len({tuple(x) for x in s.allocation()}),24)
        self.assertEqual(summary['complete'],18)
        self.assertEqual(summary['paired']['opencode']['keysOnly'],6)
        self.assertEqual(summary['byPhase']['opencode.base.recall']['notStarted'],2)
        self.assertEqual(summary['byPhase']['opencode.base.recall']['onlyDeclaredDefaults'],4)
        self.assertEqual(summary['crossClient']['recall']['matched'],10)
        for key, value in [('calls',1), ('replies',1), ('receipt',True), ('event',True)]:
            bad = copy.deepcopy(report)
            q = next(p for row in bad['rows'] for p in row['phases'] if p['state']=='refused')
            q[key] = value
            with self.assertRaises(ValueError):
                s.audit(bad)
        report['rows'].pop()
        with self.assertRaises(ValueError):
            s.audit(report)


if __name__ == '__main__':
    unittest.main()
