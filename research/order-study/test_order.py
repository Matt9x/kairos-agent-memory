"""Synthetic controls and read-only checks of the six selected wordings."""
import sys,unittest
from pathlib import Path
from itertools import product
from collections import Counter
sys.path.insert(0,str(Path(__file__).resolve().parent))
import order_trial as design
import order_score as score
from acquire import Skip

class OrderTests(unittest.TestCase):
    def setUp(self):
        self.bank=design.plan()
        self.blocks=design.allocation(self.bank)
        self.rows=[dict(**b,id=k,parent=self.bank[k]['parent'],allNamed=int(b['named']),
                    passed=b['clauses']=='aligned',wrongAction=b['listing']=='shifted',
                    proposalWrong=b['listing']=='shifted' and b['clauses']=='shifted',tokens=3,read=0)
                   for b in self.blocks for k in b['ids']]

    def test_cells_and_balance(self):
        self.assertEqual(len(self.rows),384)
        self.assertTrue(all(1==count for count in Counter(
            (b['client'],b['seed'],b['arm'],b['id'],design.condition(b)) for b in self.rows).values()))
        for cli in design.tasks.CLIENTS:
            for key in product(design.ARMS,design.ALIGNED,design.ALIGNED,(False,True)):
                selected=[b['period'] for b in self.blocks if cli==b['client'] and
                          key==(b['arm'],b['clauses'],b['listing'],b['named'])]
                self.assertEqual((len(selected),sum(selected)),(2,17))

    def test_permutation_effects(self):
        effects=score.factorial(self.rows)
        for r in effects:
            diff=r['clauses'],r['listing'],r['interaction']
            expected={'passed':(-100,0,0),'wrongAction':(0,100,0),'proposalWrong':(50,50,100)}
            self.assertEqual(diff,expected.get(r['metric'],(0,0,0)))
            if r['population']=='without101':self.assertEqual(r['owners'],5)
        with self.assertRaises((ValueError,Skip)):score.factorial(self.rows[:-1])

    def test_binding_order_and_noncall(self):
        names=['left','right','unit']
        bank={'aligned':names,'shifted':names[1:]+names[:1]}
        for call,syntax,order in [
             ('api(left,right,unit)','positional','aligned'),('api(right,unit,left)','positional','shifted'),
             ('api(unit,right,left)','positional','other'),('api(left,b=right,c=unit)','mixed','hasKeyword'),
             ('api(a=left,b=right,c=unit)','keyword','hasKeyword'),('...','unknown','unknown'),
             ('api(left,right,external())','unknown','unknown')]:
            self.assertEqual(score.order_form(call,names,bank),(syntax,order))
if __name__=='__main__':unittest.main()
