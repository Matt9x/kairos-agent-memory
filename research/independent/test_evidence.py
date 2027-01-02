"""Separate synthetic checks for eligibility, receipts and interpretation. Never reads a live result."""
import ast,copy,inspect,sys,unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parent))
from acquire import Skip,sha
from model_io import compact
import verify_evidence as audit
import qualification as gate
import statistics_core as stats
import test_statistics_core
import runner

class TestOfficialReceipt(unittest.TestCase):
    def setUp(self):
        self.key='ka000000000'
        variables=['batch','maximum']
        prefix=f'# kairos: {self.key}\ndef adapt(api, batch, maximum):\n    return '
        call='api(batch, limit=maximum)'
        saved=prefix+call+'\n'
        source='symbol:'+self.key+'/policy.py#quota'
        self.meta=dict(repo='mock/example',symbol='quota',category='repeat',roleChange=False,
            oldSha=sha(b'earlier'),newSha=sha(b'later'),newParams=[['items','both',True],['limit','kw',True]],
            wording=dict(prior={'items':'batch','limit':'maximum'},roles={'items':'batch','limit':'maximum'}))
        self.contract=dict(prefix=prefix,suffix='\n',sourceSha256=self.meta['newSha'],variables=variables,
                           params=self.meta['newParams'],expected=self.meta['wording']['roles'])
        self.sub=dict(sha256=sha(saved.encode()),adapter=saved)
        self.block=dict(pair=1,client='codex',arm='candidate',hint=False,seed=82001,ids=[self.key])
        self.dates={self.key:dict(version='1.0',date='2021-05-10')}
        self.info=dict(last=(prefix+'...\n').encode(),host={'example':call},
            brief=dict(targetVersion='2.0',symbol='quota',repo=self.meta['repo'],request='Use these inputs',variables=variables))
        packet=dict(key=self.key,status='eligible',example=call,evidence=dict(signature='api(items, *, limit)',sourceId=source))
        surface=runner.envelope('candidate',self.key,self.info['brief'],{},packet,{},packet['evidence']['signature'])
        actions=['lab_begin','lab_finish']
        self.row=dict(actorDigest=sha(b'sample'),category='repeat',roleChange=False,id=self.key,client='codex',
          repo='mock/example',model=runner.MODEL,fileDigest=self.sub['sha256'],applied=True,passed=True,checks=3,
          metered=True,modelRequests=3,rounds=3,inputTokens=300,outputTokens=60,clientMs=3000,toolCalls=actions,
          cold=True,coldAttempts=1,clientOk=True,operation='reuse',reads=0,delivered=True,example=True,
          signature=True,registration='stored',registrationMs=0,lens=True,anchor='eligible',initialExample=True,
          initialSignature=True,adopted=True,reuseSaved=True,staleExposure=False,wrongAction=False,
          staleAction=False,staleProposal=False,matchedPrior=True,proposalWrong=False,sourceRead=False,
          startupObserved=True,startupMs=900,modelMs=150,modelLoadMs=30,wireBytes=660,mcpMs=3.5)
        self.wire=dict(actorDigest=self.row['actorDigest'],currentSource=self.meta['newSha'],oldSource=self.meta['oldSha'],
            proposedDigest=sha(call.encode()),write=dict(id=self.key,status='stored',elapsedMs=0),
            turns=[dict(inputTokens=100,outputTokens=20,contextLimit=8192,requestDigest='a'*64,
                        responseDigest='b'*64,round=i+1,selected=s,httpIn=180,httpOut=40,
                        modelMs=50,loadMs=10,clientDelayMs=900) for i,s in enumerate(actions+['text'])],
            events=[dict(name='lab_begin',decision=None,signature=True,prior=True,serverUs=1000,excerpt=False,
                         digest=sha(compact(dict(sorted(surface.items())))),argumentDigest=sha(compact(['lab_begin',None,None,None]))),
                    dict(name='lab_finish',decision=None,serverUs=2500,signature=False,prior=False,excerpt=False,
                         digest=sha(compact(dict(proposal='received',stop=True))),argumentDigest=sha(compact(['lab_finish','reuse','',None])))],
            client=dict(calls=actions,exit=0,ms=3000,completed=True))

    def verify(self,r,w):
        with patch.object(audit.materials,'make',return_value=self.info):
            audit.confirm_step(r,w,self.sub,self.contract,self.meta,'candidate',self.dates)

    def test_receipt_and_mutations(self):
        self.verify(self.row,self.wire)
        for target,key,v in [('row','applied',False),('row','passed',False),('row','lens',False),('row','adopted',False),
                ('row','inputTokens',0),('row','metered',False),('row','delivered',False),('row','toolCalls',[]),
                ('row','initialSignature',False),('row','initialExample',False),('row','staleExposure',True),
                ('row','staleAction',True),('row','staleProposal',True),('row','matchedPrior',False),
                ('row','anchor','changed'),('row','reuseSaved',False),('row','mcpMs',1),('row','modelMs',0),
                ('row','wireBytes',23),('row','startupMs',0),('wire','currentSource','0'*64),('wire','proposedDigest',''),
                ('wire','actorDigest','0'*64),('wire','oldSource','0'*64)]:
            r,w=copy.deepcopy((self.row,self.wire))
            (r if target=='row' else w)[key]=v
            with self.subTest(target=target,key=key), self.assertRaises((ValueError,Skip)):self.verify(r,w)
        w=copy.deepcopy(self.wire);w['events'][0]['digest']=sha(b'wrong')
        with self.assertRaises((ValueError,Skip)):self.verify(self.row,w)

    def test_fields_come_from_locked_scorer(self):
        tree=ast.parse(inspect.getsource(audit.score.evaluate))
        tables={n.targets[0].id:{f.arg for f in n.value.keywords} for n in ast.walk(tree)
                if isinstance(n,ast.Assign) and isinstance(n.targets[0],ast.Name) and n.targets[0].id in ('row','proof')}
        self.assertLessEqual(self.row.keys(),tables['row'])
        self.assertLessEqual(self.wire.keys(),tables['proof'])

    def test_receipt_order_and_closed_proposal(self):
        w=copy.deepcopy(self.wire)
        w['events'][1]['digest']=sha(b'wrong')
        with self.assertRaises((ValueError,Skip)):self.verify(self.row,w)
        w=copy.deepcopy(self.wire)
        w['events'].reverse()
        r={**self.row,'toolCalls':self.row['toolCalls'][::-1]}
        w['client']['calls']=r['toolCalls']
        w['turns'][0]['selected'],w['turns'][1]['selected']=r['toolCalls']
        with self.assertRaises((ValueError,Skip)):self.verify(r,w)

    def test_restart_is_not_a_second_call_in_the_same_host(self):
        b=self.block
        evidence={**b,'cases':1,'registrations':1,'productionReceive':True,'editor':'Visual Studio Code',
                  'extension':'0.2.2','distinctApps':True,'distinctExtensionHosts':True,'changedGitCommit':True,
                  'exitsObserved':True,'gapMs':100}
        audit.confirm_session(evidence,b)
        for k in ('distinctApps','distinctExtensionHosts','changedGitCommit','exitsObserved','productionReceive'):
            with self.assertRaises((ValueError,Skip)):audit.confirm_session({**evidence,k:False},b)

class TestConservativeGate(unittest.TestCase):
    def test_zero_discordance_and_ambiguous_project(self):
        rows=test_statistics_core.synthetic()
        for r in rows:
            r.update(roleChange=r['id'].endswith('04'),registration='mock',anchor=None,coldAttempts=1,staleExposure=False)
        # Only synthetic IDs. A tiny number of draws makes this a fast logic test.
        sentinel=[dict(parent=69,id='fixture-01')]
        with patch.object(stats,'DRAWS',80),patch.object(gate,'read',return_value=dict(selected=sentinel)):
            report=stats.analyze(rows)
            detail=gate.assessment(rows,report)
        self.assertEqual(detail['decision'],'hold')
        self.assertIn('paired_zero_error_contrast_uninformative',detail['restrictions'])
        self.assertEqual(detail['ambiguity']['comparisons'][0]['repositories'],63)

if __name__=='__main__':unittest.main()
