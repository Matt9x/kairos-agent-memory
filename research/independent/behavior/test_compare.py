"""No behavior library, saved proposal or model outcome is loaded by these tests."""
from itertools import product
from pathlib import Path
import sys,unittest
sys.path.insert(0,str(Path(__file__).resolve().parent))
import compare
from acquire import Skip,read
from test_statistics_core import synthetic

class BehaviorComparison(unittest.TestCase):
    def test_analytic_weights_agree_with_all_small_empirical_draws(self):
        for d in ([1],[2,-1],[0,0,0],[-1,-2,1,2,0]):
            totals=sorted(100*sum(s)/(2*len(d)) for s in product(d,repeat=len(d)))
            r=compare.paired_interval(d)
            self.assertEqual(str(len(totals)),r['orderedResamples'])
            self.assertEqual(r['interval95Pp'],[totals[(p*len(totals)-1)//40] for p in (1,39)])
            self.assertEqual(r['pointPp'],100*sum(d)/(2*len(d)))

    def setUp(self):
        self.rows=synthetic()
        self.pins=read(compare.HERE/'versions.json')
        projects=self.pins['rows']
        self.controls=[];self.results=[]
        for i,p in enumerate(projects):
            p['id']='fixture-%02d'%i
            self.controls.append(dict(id=p['id'],parent=p['parent'],positive=dict(accepted=True,calls=4)))
        for i,r in enumerate(self.rows):
            r['fileDigest']='%064x'%i
            idx=int(r['id'][-2:])
            if idx>=len(projects):continue
            self.results.append(dict(r,static=r['passed'],partial=projects[idx]['status']=='partial',
                accepted=r['passed'],calls=4 if r['applied'] else 0,
                reason='ok' if r['passed'] else 'behavior_mismatch' if r['applied'] else 'unfilled'))

    def test_separate_matching_bytes_and_partial(self):
        summary,detail=compare.compare(self.rows,self.results,self.pins,self.controls)
        self.assertEqual((summary['scored'],summary['partial']),(680,40))
        self.assertEqual(len(detail['perProject']),360)
        baseline=[p for p in detail['panels'] if p['arm']=='none' and p['client']=='codex' and not p['hint']]
        self.assertEqual([r['n'] for r in baseline],[34,12,2,20,2])
        self.assertEqual(baseline[0]['candidateMinusThisArm']['pointPp'],50)
        self.assertNotIn('candidateMinusThisArm',baseline[-1])

    def test_reject_missing_repeated_or_different_file(self):
        for results in (self.results[:-1],self.results[1:]+self.results[1:2],
                        [{**self.results[0],'fileDigest':'wrong'}]+self.results[1:]):
            with self.assertRaises((Skip,ValueError)):
                compare.compare(self.rows,results,self.pins,self.controls)
if __name__=='__main__':unittest.main()
