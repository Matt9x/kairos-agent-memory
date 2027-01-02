"""Synthetic checks only. No trial files, clients, model or network."""
import itertools,sys,tempfile,unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
import design,api_driver as driver,role_oracle
from acquire import Skip

class Checks(unittest.TestCase):
    def test_role_boundaries(self):
        self.assertEqual(role_oracle.controls(),8)

    def test_balance(self):
        for n in range(1,17):
            ids=[f'k{i:010d}' for i in range(n)]
            p=design.allocation(ids)
            self.assertTrue(design.validate(p,ids))
            self.assertEqual(sum(len(b['ids']) for b in p),n*96)
            self.assertEqual([b['hint'] for b in p],sorted(b['hint'] for b in p))
            self.assertEqual(p,design.allocation(list(reversed(ids))))
            for arm,goal in itertools.product(design.ARMS,design.GOALS):
                actual={b['requestedIntent'] for b in p if b['goal']==goal and b['arm']==arm}
                self.assertEqual(actual,{dict(choice={'keep':'repeat','swap':'adapt'}[goal],guarded='auto').get(arm)})

    def test_no_trait_in_physical_session(self):
        keys=['k0000000011','k0000000012']
        blocks=design.allocation(keys)
        for b in blocks:
            actual=design.physical(b)
            self.assertEqual(set(actual),{'pair','ids','client','arm','seed','hint'})
            self.assertEqual(actual['arm'],'guarded' if b['arm']=='choice' else b['arm'])
        for field,value in [('goal','wrong'),('arm','choice!'),('hint',None),('period',99),('pair',123)]:
            with self.assertRaises(ValueError):design.validate([{**blocks[0],field:value},*blocks[1:]],keys)
        with self.assertRaises(ValueError):design.validate(blocks[1:],keys)
        with self.assertRaises(ValueError):design.allocation(keys+keys)

    def test_locked_driver_does_not_update_the_product(self):
        with tempfile.TemporaryDirectory() as root:
            p=Path(root)
            driver.stage(p,True)
            for flag in (None,'repeat','adapt','auto'):
                with driver.host(p,flag) as d:
                    self.assertEqual(d.LOCK,driver.VSIX)
                    self.assertEqual(d.HERE,p)
            with self.assertRaises((ValueError,Skip)):
                with driver.host(p,'unguarded'):pass
            (p/'guarded.cjs').write_bytes(b'changed')
            with self.assertRaises((ValueError,Skip)):driver.stage(p,False)
if __name__=='__main__':unittest.main()
