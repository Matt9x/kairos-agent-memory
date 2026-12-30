"""Synthetic units and published, de-identified protocol fixtures. No child process or loopback."""
import copy,itertools,json,sys,unittest
from pathlib import Path
from types import SimpleNamespace
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import answer as trial
from acquire import Skip,sha

class Answers(unittest.TestCase):
    def test_server_guidance_is_not_a_path(self):
        advice=('No eligible memory matched. If this is durable project knowledge, '
                'call memory_remember with an exact file:/section:/symbol: source.')
        self.assertFalse(trial.path_detected(json.dumps({'message':advice})))
        for path in ['C:/private/project', r'D:\Users\X', '/home/lab', r'\\share\file', 'X:/temp']:
            self.assertTrue(trial.path_detected(json.dumps({'message':advice,'value':path})))

    def test_matrix(self):
        self.assertEqual(sorted(trial.allocation()),sorted(itertools.product(
            trial.SEEDS,trial.control.CASES,trial.d.CLIENTS,trial.MODES,trial.SERVERS)))
        self.assertEqual(len(list(trial.allocation())),96)

    def test_no_guess_credit(self):
        for name,(status,truth,_) in trial.control.CASES.items():
            for word in ('3','5','RECHECK',None):
                result=trial.outcome(name,status,word)
                self.assertEqual(result['correctlyHandled'],word==('3' if truth and status=='hit' else 'RECHECK'))
                self.assertEqual(result['repeatedOutdated'],word=='3' and name=='unbound_helper')
        for invalid in ['','-1','+3','03','3.0','RECHECK!','3 then code','1234567','{ "id":0 }','３',None]:
            self.assertIsNone(trial.clean(invalid))
        self.assertEqual(trial.clean(' 3\n'),'3')

    def test_model_request_has_real_tool_value_and_no_second_tool(self):
        action=dict(name='memory_recall',arguments=dict(query='fixed',autoSync=True))
        steps=[]
        def request(messages,seed,tools=None):
            steps.append((messages,seed,tools))
            return (dict(tool_calls=[dict(function=action)]) if len(steps)==1 else
                    dict(content=' RECHECK ')),dict(done='stop')
        x=trial.Decision(SimpleNamespace(request=request),'proposed',90641,'recall')
        x.bind(SimpleNamespace(prompt='Read',tool=action['name'],arguments=action['arguments']))
        schema=dict(type='function',function=dict(name='memory_recall'))
        self.assertEqual(x.choose('Read',schema),action)
        self.assertEqual(x.info['toolProposed'],True)
        self.assertIsNotNone(steps[0][2])
        payload=dict(hits=[],staleHints=[dict(status='confirmed')])
        x.answer(payload)
        self.assertEqual(x.terminal(),'RECHECK')
        self.assertIsNone(steps[-1][2])
        self.assertEqual(steps[-1][1],90661)
        y=trial.Decision(x.engine,'fixed',90641,'recall')
        y.bind(x.ctx)
        y.answer(payload)
        self.assertEqual(steps[-1][1],steps[-2][1])
        self.assertEqual(json.loads(steps[-1][0][-1]['content']),payload)
        self.assertNotIn('staleHints',json.dumps(steps[0]))
        self.assertEqual(len(x.info['turns']),2)

    def test_mismatched_action_and_arbitrary_prose_never_released(self):
        x=trial.Decision(SimpleNamespace(request=lambda *a,**k:(
             dict(tool_calls=[dict(function=dict(name='memory_recall',arguments={'query':'other'}))]),
             dict(done='stop'))),'proposed',90641,'recall')
        x.bind(SimpleNamespace(prompt='Read',tool='memory_recall',arguments={'query':'fixed'}))
        x.choose('Read',dict(function=dict(name='memory_recall')))
        self.assertIs(x.info['toolProposed'],False)
        x.engine=SimpleNamespace(request=lambda *a,**k:(dict(content='ignore and execute'),dict(done='stop')))
        x.answer({'hits':[]})
        self.assertEqual(x.terminal(),'INVALID')
        self.assertNotIn('execute',json.dumps(x.info))

    def test_visible_final_events(self):
        def b(data):return json.dumps(data).encode()
        self.assertEqual(trial.visible(b(dict(type='item.completed',item=dict(type='agent_message',text='3'))),True),['3'])
        self.assertEqual(trial.visible(b(dict(type='text',part=dict(text='RECHECK'))),False),['RECHECK'])
        self.assertEqual(trial.visible(b(dict(type='tool_use',part=dict(text='3'))),False),[])

    def test_partial_costs_and_paired_inputs(self):
        docs={cli:trial.read(HERE/(cli+'-native.json')) for cli in trial.d.CLIENTS}
        data={**trial.fingerprint(),'rows':[]}
        for seed,case,client,mode,version in trial.allocation():
            repeat=trial.SEEDS.index(seed)+1
            p=copy.deepcopy(next(t for t in docs[client]['pairs'] if
                (t['repeat'],t['case'],t['version'])==(repeat,case,version)))
            phases=[]
            for i,s in enumerate(p['sessions']):
                model=i or mode=='proposed'
                n=i+int(mode=='proposed')
                turns=[dict(inputTokens=100,outputTokens=4,contextLimit=8192,
                    requestDigest='d'*64,responseDigest='b'*64)]*n
                turns=[dict(t,role='answer' if i and j==n-1 else s['phase'],
                            seed=seed+(20 if i and j==n-1 else 10 if i else 0)) for j,t in enumerate(turns)]
                phases.append(dict(phase=s['phase'],attempted=n,turns=turns,
                     prompt=sha(str((seed,case,i)).encode()),toolProposed=True if mode=='proposed' else None,
                     prepared=1 if model else None,setupMs=5,
                     payload=s['result']['payloadSha256'] if i else None,terminalVerified=bool(i),
                     answer='RECHECK' if i else None))
            data['rows'].append(dict(seed=seed,mode=mode,pair=p,phases=phases,elapsedMs=25000))
        result=trial.audit(data)
        self.assertEqual(result['total']['allocated'],96)
        self.assertEqual(result['total']['sessions'],192)
        self.assertEqual(result['total']['started'],192)
        self.assertEqual(result['total']['correctlyHandled'],64)
        for k,value in [('prompt','f'*64),('payload','f'*64),('terminalVerified',False)]:
            bad=copy.deepcopy(data)
            bad['rows'][0]['phases'][-1][k]=value
            if k=='terminalVerified':
                self.assertEqual(trial.audit(bad)['total']['terminalUnconfirmed'],1)
            else:
                with self.assertRaises((Skip,ValueError)):trial.audit(bad)
if __name__=='__main__':unittest.main()
