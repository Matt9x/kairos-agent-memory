"""Checks for equal-repository weights, cost denominators, and clean negative controls."""
import unittest
from analysis import contrasts
from mapping import design, render
from transfer import tasks as requests
from live_diagnostic import allocation
from collections import Counter


class AnalysisTest(unittest.TestCase):
    def test_unequal_sizes(self):
        rows=[]
        for i,repo in enumerate(['small','large','large','large']):
            for arm in ('review','current'):
                rows.append(dict(id=str(i),repo=repo,model='test',seed=9,arm=arm,read=False,
                    passed=(repo=='small')==(arm=='review'),tokens=10,stalePattern=False,wrongReuse=False,
                    requestHash='question'))
        d=contrasts(rows)['current']
        self.assertAlmostEqual(d['passDelta']['estimate'],0)
        self.assertAlmostEqual(d['pooledPassDelta']['estimate'],-.5)
        self.assertAlmostEqual(d['tokensPerSuccessSaved']['estimate'],-2)
        self.assertIsNone(d['tokensPerSuccessSaved']['ci95'])
        self.assertEqual(d['tokenTotalChange']['estimate'],0)
        self.assertEqual((d['wins'],d['losses'],d['changedFirstPrompt']),(1,3,0))
        with self.assertRaises(AssertionError):contrasts(rows[:-1])

    def test_mapping_renderer(self):
        semantics=['first','last']
        variables=['alpha','beta']
        self.assertEqual(render(variables,semantics,{'alpha':'last','beta':'first'}),'api(last=alpha, first=beta)')
        for data in ({'alpha':'last'},{'alpha':'other','beta':'last'},
                     {'alpha':'first','beta':'first'},{'alpha':{},'beta':'last'}):
            self.assertEqual(render(variables,semantics,data),'')

    def test_mapping_balance(self):
        plan=design()
        self.assertEqual(len(requests()),32)
        self.assertEqual(len(plan),256)
        for a,b in zip(plan[::2],plan[1::2],strict=True):
            self.assertEqual({a['arm'],b['arm']},{'current','plus'})
            for k in ['id','seed','model','client','variables']:
                self.assertEqual(a[k],b[k])

    def test_host_vs_agent(self):
        plan=allocation()
        self.assertEqual(len(plan),288)
        c=Counter((r['model'],r['client'],r['arm'],r['recallFirst']) for r in plan)
        self.assertEqual(set(c.values()),{12})
        self.assertEqual(len(c),24)

if __name__=='__main__':unittest.main()
