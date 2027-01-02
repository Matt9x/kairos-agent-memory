"""Pure fixture and receipt tests. No editor, package installation, Git or model."""
import ast
import sys
import tempfile
import unittest
from pathlib import Path

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import preflight_desktop as smoke


class Tests(unittest.TestCase):
    def test_real_shared_stager_isolates_seed_and_preserves_identity(self):
        scratch=HERE/'.scratch'
        scratch.mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=scratch) as folder:
            base=Path(folder); work=base/'fixture'; work.mkdir()
            samples=base/'materials'
            lookup=smoke.prepare(samples)
            host=smoke.driver(lookup,'0'*64)
            first,old=host.stage(work,samples,list(lookup),'s1')
            self.assertEqual(host.HERE,HERE)
            self.assertEqual(len(first),len(smoke.CASES))
            self.assertEqual(sum(e['authorizeCurrent'] for e in first),1)
            for item in first:
                self.assertEqual(set(item),{'id','example','sourceId','authorizeCurrent'})
                self.assertEqual(item['example'],smoke.PRIOR)
                self.assertEqual(item['sourceId'],'symbol:'+item['id']+'/policy.py#quota')
            second,now=host.stage(work,samples,list(lookup),'s2',old)
            for item in second:
                k=item['id'];case=lookup[k]
                self.assertEqual(set(item),{'id','variables','intent'})
                self.assertEqual(item['intent'],case['intent'])
                self.assertEqual(item['variables'],case['names'].split(', '))
                host.validate(case['code'],item['variables'])
                for member in ['policy.py','adapter.py']:
                    self.assertEqual(old[k][member]['identity'],now[k][member]['identity'])
                    for stage in ['s1','s2']:
                        ast.parse((samples/k/stage/member).read_text('utf8'))
                if case['annotated']:
                    tree=ast.parse((work/k/'adapter.py').read_text('utf8'))
                    self.assertEqual(len(tree.body),2)
                    self.assertIsInstance(tree.body[1].returns,ast.Name)

    def test_omission_and_roles_are_independent_controls(self):
        cases={c['name']:c for c in smoke.CASES}
        self.assertEqual(len(cases),len(smoke.CASES))
        self.assertEqual({c['intent'] for c in cases.values()},{None,'auto','repeat','adapt'})
        self.assertEqual(cases['omitted']['status'],'current')
        self.assertEqual(cases['auto-equivalent']['status'],'eligible')
        self.assertEqual(cases['repeat-equivalent']['status'],'eligible')
        self.assertEqual(cases['auto-intentional-swap']['code'],cases['adapt-intentional-swap']['code'])
        self.assertEqual(cases['auto-intentional-swap']['reason'],'ROLE_CONFLICT')
        self.assertIsNone(cases['adapt-intentional-swap']['reason'])
        self.assertEqual(cases['declined-without-grant']['reason'],'NO_EVIDENCE')
        self.assertEqual(cases['unresolved-on-receipt']['reason'],'NO_EVIDENCE')
        self.assertEqual(cases['unbound-is-not-conflict']['reason'],'UNBINDABLE_CALL')

    def test_wrong_source_and_example_leak_are_rejected(self):
        k='k0000000001'
        source='symbol:'+k+'/policy.py#quota'
        evidence={'sourceId':source,'signature':'api(first, second)'}
        packet={'key':k,'sourceId':source,'status':'current','evidence':evidence}
        event={'id':k,'packet':packet,'selected':True,'lens':True,'currentOnly':True}
        self.assertEqual(smoke.inspect(k,event,smoke.PRIOR),{'id':k,'code':smoke.PRIOR})
        for change in [{'sourceId':smoke.KEY},{'example':smoke.PRIOR},{'key':'other'}]:
            with self.assertRaises(ValueError):
                smoke.inspect(k,{**event,'packet':{**packet,**change}},smoke.PRIOR)

    def test_invalid_inference_never_counts_as_production_conflict(self):
        case=next(c for c in smoke.CASES if c['name']=='declined-without-grant')
        old=dict(selected=True,applied=False,registered=False,reason='AMBIGUOUS_SYMBOL',currentOnly=False)
        new=dict(**old,intent='auto',status=None,publications=0,lens=False,example=False,signature=False,
                 selectionValidated=False,checkedProposal=smoke.sha(smoke.PRIOR.encode()),apiChecked=False,
                 callValidated=False,guardReason='NO_EVIDENCE',guardDeclined=True,fileDigest='same',docSha256='same')
        self.assertFalse(smoke.evaluate(case,old,new)['checksFailed'])
        for change in [{'apiChecked':True},{'guardReason':'ROLE_CONFLICT'},{'fileDigest':'edited'},{'lens':True}]:
            self.assertTrue(smoke.evaluate(case,old,{**new,**change})['checksFailed'])

if __name__=='__main__':
    unittest.main()
