"""Offline input checks. No network, project execution, actor or review responses."""
from copy import deepcopy
from pathlib import Path
import sys
import unittest

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import acquire
import materials as m
import verify_inputs as v


class Inputs(unittest.TestCase):
    def test_static_population(self):
        meta=v.audit()
        self.assertEqual((meta['candidates'],meta['old'],meta['pairedSources']),(160,109,96))
        self.assertEqual(meta['owners'],16)
        self.assertEqual(meta['subjects'],32)
        self.assertEqual(meta['mentionOrder'],{'first':8,'second':8})
        self.assertFalse(meta['originalArchivesChecked'])
        self.assertFalse(meta['logicAndSentinelChecks'])

    def test_only_request_changes(self):
        changed=m.catalog('swap')
        for key,row in m.catalog().items():
            a,b=m.make(row),m.make(changed[key])
            for k in ('key','host','first','last'):
                self.assertEqual(a[k],b[k])
            self.assertNotEqual(a['target'],b['target'])
            self.assertEqual({k for k,x in a['brief'].items() if x!=b['brief'][k]},{'request'})
            self.assertFalse({'goal','roles','prior','swap','newCall','label','category'} & set(a['brief']))

    def test_unknown_goal(self):
        with self.assertRaises(acquire.Skip):m.catalog('guessed')

    def test_independent_binding_rejects_invalid_calls(self):
        fields=[['left','pos',True],['center','both',True],['right','kw',True]]
        names=['a','b','c']
        correct=v.independent_binding('api(a, b, right=c)',names,fields)
        self.assertEqual(correct,{'left':'a','center':'b','right':'c'})
        self.assertNotEqual(correct,v.independent_binding('api(b, a, right=c)',names,fields))
        for code in ['api(a,b,c)','api(a,b,right=a)','api(a,b,right=c,extra=x)',
                     'f(a,b,right=c)','api(a,b,right=other())','api(left=a,center=b,right=c)']:
            with self.subTest(code=code),self.assertRaises((TypeError,ValueError,acquire.Skip)):
                v.independent_binding(code,names,fields)

    def setUp(self):
        self.fields=dict(parent=0,newParams=[['primary','both',True],['secondary','both',True],
                         ['count','kw',True]],
                         oldForm=[['primary'],['secondary','count']],
                         newForm=[[],['primary','secondary','count']],swap=['primary','secondary'],
                         category='repeat',roleChange=False)
        self.fields['oldParams']=[['primary','both',True],['secondary','both',True],['count','kw',True],
                                  ['legacy','kw',False]]
        self.roles={'primary':'blue','secondary':'green','count':'size'}
        self.before=dict(parent=0,roles=self.roles,prior=self.roles,request='Use blue before green for size rounds.')
        self.after=dict(roles={'primary':'green','secondary':'blue','count':'size'},
                        request='Use blue after green for size rounds.')

    def test_question_pair_contract(self):
        m.check_labels(self.fields,self.before,self.after)
        for attack in ['Use green before blue for size rounds.','Use blue after green for size rounds. PRIOR',
                       'Use blue after green for size rounds. PRIMARY','Use blue after green for size rounds. LEGACY',
                       'Use blue after green for size rounds. api(blue)',
                       'Use blue after green for size rounds. blue','Use blue after green.']:
            with self.subTest(attack=attack),self.assertRaises(acquire.Skip):
                m.check_labels(self.fields,self.before,{**self.after,'request':attack})

    def test_extra_telemetry_cannot_enter_brief(self):
        for extra in ('goal','truth','oldCall','expected','visible'):
            with self.subTest(field=extra),self.assertRaises(acquire.Skip):
                m.check_labels(self.fields,self.before,{**self.after,extra:0})

    def test_exactly_one_pair_permutation(self):
        for bad in (self.roles,{'primary':'size','secondary':'blue','count':'green'},
                    {'primary':'green','secondary':'blue','count':'blue'}):
            with self.subTest(bad=bad),self.assertRaises(acquire.Skip):
                m.check_labels(self.fields,self.before,{**self.after,'roles':bad})

    def test_immutable_pin_validation(self):
        sample=next(iter(m.P.values()))
        v.signed(sample)
        for k,value in [('archiveSha256','broken'),('repo','other/test'),('license','unknown'),
                        ('tag','mismatch'),('commit',sample['old']['commit']),
                        ('published',sample['old']['published'])]:
            wrong=deepcopy(sample)
            wrong['new'][k]=value
            with self.subTest(key=k),self.assertRaises(acquire.Skip):v.signed(wrong)


if __name__=='__main__':unittest.main()
