"""Synthetic only. No HTTP calls or external apps required."""
import json,sys,unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
from provider import action,trace_item,Request,WireFailure,ALLOWED,compact,sha
from runner import validate,envelope

class Stub:
    name='local'
    def __init__(self,*answers):
        self.answers=iter(answers)
        self.calls=[]
    def request(self,messages,seed,tools):
        self.calls.append((messages,seed))
        return next(self.answers),dict(inputTokens=10,outputTokens=2,done='stop')

def body(events=()):
    return dict(tools=[dict(function=dict(name='kairos_'+n,description=n,parameters={'type':'object'}))
                for n in ALLOWED],messages=[{'role':'user','content':'task'}]+[
                  dict(role='tool',content=json.dumps(q)) for q in events])

def tool(name,**kwargs):
    return {'tool_calls':[dict(function=dict(name=name,arguments=kwargs))]}

def event(i,name,value,action=None,code=None):
    return dict(name=name,value=value,session='one',step=i,serverUs=12,
                argumentDigest=sha(compact([name,action,code,None])))
def req(*answers):
    return Request('opencode',Stub(*answers),2,dict(marker='one',open={'key':'case'}),'task')

class Tests(unittest.TestCase):
    def test_receipt_authenticity(self):
        q=event(1,'lab_begin',{'key':'case'})
        text=json.dumps(q)
        self.assertEqual(trace_item(text,'one'),q)
        for output,why in [([dict(text=text)]*2,'duplicate'),(text.replace('one','two'),'foreign'),
                    ('no result','missing'),(json.dumps(dict(session='one')),'truncated')]:
            with self.assertRaisesRegex(WireFailure,why):trace_item(output,'one')
    def test_no_unacknowledged_edits(self):
        r=req(tool('lab_begin'),tool('lab_finish',action='write',code='api(x)'),{'content':'ok'})
        first=event(1,'lab_begin',{'key':'case'})
        r.turn(body(),b'1')
        r.turn(body([first]),b'2')
        self.assertIsNone(r.proposal)
        changed=event(2,'lab_finish',{'proposal':'received','stop':True},'write','api(y)')
        with self.assertRaisesRegex(WireFailure,'changed_tool_arguments'):r.turn(body([first,changed]),b'3')
        self.assertIsNone(r.proposal)
        self.assertEqual(r.modelStarts,2)
    def test_count_all_rounds_and_strip_receipt_envelope(self):
        r=req(tool('lab_begin'),tool('lab_finish',action='write',code='api(x)'),{'content':'ok'})
        receipt=event(1,'lab_begin',{'key':'case'})
        done=event(2,'lab_finish',{'proposal':'received','stop':True},'write','api(x)')
        for i,events in enumerate([[],[receipt],[receipt,done]]):
            r.turn(body(events),str(i).encode())
        self.assertEqual(r.proposal,dict(code='api(x)',action='write'))
        self.assertEqual(r.engine.calls[1][0][-1]['content'],'{"key":"case"}')
        self.assertEqual(sum(s['inputTokens']+s['outputTokens'] for s in r.steps),36)
        with self.assertRaisesRegex(WireFailure,'after_stop'):r.turn(body(),b'')
        self.assertEqual(r.modelStarts,len(r.steps))
    def test_malformed_actions_are_costed(self):
        for answer in ({'tool_calls':[None]}, {'tool_calls':[{'function':None}]},
            {'tool_calls':2},tool('exec'),tool('lab_finish',code=2,action='write'),tool('lab_read'),
            tool('lab_begin',sample='wrong'),tool('lab_read',view='signature',code=''),
            {'tool_calls':tool('lab_begin')['tool_calls']*2}):
            r=req(answer)
            r.turn(body(),b'')
            self.assertTrue(r.stop in ('invalid_arguments','parallel_actions','unknown_tool'))
            self.assertEqual(len(r.steps),1)
            self.assertEqual(r.sent,[])
            self.assertTrue(r.closed)
    def test_local_guard_does_not_repair(self):
        task=dict(variables=['first','last'],symbol='make')
        text='def make(one, *, two): pass'
        for a,b in [('api(first, last)','unbound'),('api(first, two=one)','invalid_expression'),
                    ('api(first, two=last)','proposed'),('api(last, two=first)','proposed'),
                    ('api(..., two=last)','invalid_expression')]:
            self.assertEqual(validate(dict(action='write',code=a),task,None,text)[2],b)
        for example,code in [(None,''),('api(first, two=last)','unacknowledged')]:
            self.assertEqual(validate(dict(action='reuse',code=code),task,example,text)[2],'not_offered')
    def test_unavailable_does_not_fall_back(self):
        b=dict(repo='test',targetVersion='1',symbol='demo',variables=['x'],request='Use x')
        for k in ('none','date','m4','candidate','current'):
            outcome=envelope(k,'a',b,dict(date='last',version='0'),None,
                         dict(status='blocked',example='api(never)'), 'api(x)')
            self.assertNotIn('prior',outcome)
            self.assertEqual('signature' in outcome,k=='current')
        from acquire import Skip
        with self.assertRaisesRegex(Skip,'exposure'):
            envelope('candidate','a',b,{},dict(key='a',status='changed',example='api(stale)'),{},'api(x)')
if __name__=='__main__':unittest.main()
