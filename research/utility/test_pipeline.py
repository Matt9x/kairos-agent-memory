"""Synthetic and integrity checks. No inference and no remote or workspace access."""
import json,sys,unittest,tempfile
from pathlib import Path
from collections import Counter
from dataclasses import dataclass
from allocation import schedule, repair_order, ARMS
from binding import declared,signature,project,load_pinned
from run_agent import safe_answer,episode,routing
from prepare import HERE,tasks
from live_plan import design
from utility_oracle import verify

OLD='def adapt(a, /, size=2, *, factor=1): pass'
EXAMPLE='api(value, factor=scale)'
KEY='adapt'

class TestEvidence(unittest.TestCase):
    def test_small_projection(self):
        old=project(OLD,KEY,EXAMPLE)
        self.assertTrue(old)
        self.assertEqual(project('def adapt(a, n=None, *, factor=42): return a',KEY,EXAMPLE),old)
        self.assertIsNone(project('def adapt(a, *, scale=2): pass',KEY,EXAMPLE))
        self.assertIsNone(project('def adapt(a, *, factor=1, must): pass',KEY,EXAMPLE))
        self.assertNotEqual(project('def adapt(b, a, *, factor=1): pass',KEY,EXAMPLE),old)
        self.assertIsNone(project('def adapt(: pass',KEY,EXAMPLE))
        self.assertIsNone(project(OLD+'\n'+OLD,KEY,EXAMPLE))
        self.assertEqual(signature(declared(OLD,KEY)),'api(a, /, size=..., *, factor=...)')

    def test_proposal_is_inert(self):
        self.assertEqual(safe_answer('api.execute(item)'),'')
        self.assertEqual(safe_answer('api(check())'),'')
        self.assertEqual(safe_answer('api(1)'),'')
        self.assertIsNone(project(OLD,KEY,'api(call(), factor=scale)'))
        self.assertIsNone(project(OLD,KEY,'api(value, factor=value)'))
        self.assertEqual(project('def f(one, *args): pass','f','api(x, y)'),
                         '["py-call/v1","f",[["x","one"],["y","args",0]]]')
        self.assertIsNone(project('def f(x, **opts): pass','f','api(x, old=y)'))

    def test_negative_control(self):
        t={'symbol':KEY,'variables':['value','scale'],'oldCall':EXAMPLE,'newCall':'api(value, resize=scale)'}
        new='def adapt(a, /, *, resize=1): pass'
        self.assertFalse(verify(t,new,EXAMPLE)['passed'])
        self.assertTrue(verify(t,new,t['newCall'])['passed'])
        self.assertIsNone(project(new,KEY,EXAMPLE))
        self.assertTrue(verify(t,OLD,EXAMPLE,era='old')['passed'])

    def test_inputs(self):
        with tempfile.TemporaryDirectory() as temp:
            for path in ('..','../outside','/a','C:/tmp/e','file'):
                with self.assertRaises((ValueError,FileNotFoundError)):
                    load_pinned(Path(temp),dict(sha='0'*40,path=path,sha256='0'*64))

    def test_menu(self):
        x={'decisions':{'review':{'node':False},'m4':{'node':False}},'oldCall':EXAMPLE,
           'repo':'sample','targetVersion':'v2','sourceVersion':'v1','symbol':'adapt','signature':'api(a, *, flag)',
           'request':'Bind the values.','variables':['x','y']}
        self.assertEqual(routing(x,'review','node'),(False,True,False))
        self.assertEqual(routing(x,'nohint','node'),(False,False,False))
        self.assertEqual(routing(x,'eager','node'),(False,True,True))
        self.assertEqual(routing(x,'current','node'),(False,False,True))
        self.assertEqual(routing(x,'version','node'),(True,False,False))
        prompts=[]
        class Simulated:
            def ask(self,p,a,seed):
                prompts.append(p)
                assert 'reuse' not in a
                return ('inspect','',{}) if 'inspect' in a else ('write','api(x, flag=y)',{})
        result=episode(Simulated(),dict(arm='review',client='node',seed=0),x)
        self.assertEqual(len(result['calls']),2)
        self.assertNotIn(EXAMPLE,''.join(prompts))
        self.assertNotIn('api(a, *, flag)',prompts[0])
        self.assertIn('api(a, *, flag)',prompts[1])

    def test_frozen_schedules(self):
        index=tasks()
        grouped={k:{t['repo'].split('/')[0] for t in index if t['split']==k} for k in ['development','test']}
        self.assertFalse(grouped['test']&grouped['development'])
        for split,count in [('development',294),('test',1848)]:
            expected=schedule(index,split)
            self.assertEqual(expected,json.loads((HERE/'data'/('order-'+split+'.json')).read_bytes()))
            self.assertEqual(len(expected),count)
            self.assertEqual(set(Counter(r['arm'] for r in expected).values()),{count//len(ARMS)})
        self.assertEqual(repair_order(json.loads((HERE/'repairs/tasks.json').read_bytes())),
                         json.loads((HERE/'data/order-repairs.json').read_bytes()))
        self.assertEqual(design(),json.loads((HERE/'data/order-live.json').read_bytes()))

if __name__=='__main__':unittest.main()
