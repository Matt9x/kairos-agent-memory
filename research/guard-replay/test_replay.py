"""Offline controls. No editor, runner, external checkout, interpreter of proposals or model."""
from pathlib import Path
import contextlib
import io
import sys
import tempfile
import unittest
from unittest.mock import patch

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import actions as a
import replay
import report

K='k0000000000'
V=['low','high']
F=[['bottom','both',True],['top','both',True]]
OLD='api(low, high)'
ALT='api(top=high,bottom=low)'
SWAP='api(high, low)'
BODY=b'def adapt(api, low, high):\n    return ...\n'
def proposal(code):
    return BODY.replace(b'...',code.encode()) if code else BODY

def synthetic():
    blocks=[]; submissions=[]
    for i,code in enumerate([OLD,OLD,ALT,SWAP,None],1):
        body=proposal(code)
        blocks.append(dict(pair=i,ids=[K],arm='candidate',seed=i,client='local',hint=False))
        submissions.append(dict(pair=i,id=K,adapter=body.decode(),sha256=a.digest(body)))
    return blocks,submissions,{K:{'body':BODY,'variables':V}}

def action_plan():
    return a.plan_rows(*synthetic(),12)


class Tests(unittest.TestCase):
    def test_coverage(self):
        plan,codes=action_plan()
        self.assertEqual(len(plan['slots']),5)
        self.assertEqual(len(codes),3)
        self.assertEqual(len(plan['batches']),3)
        self.assertTrue(all(len(g)==1 for g in plan['batches']))
        self.assertIsNone(plan['slots'][-1]['callDigest'])
        self.assertEqual(set(codes),set(report.validate_plan(plan)))
        self.assertNotIn('passed',str(plan))
        self.assertNotIn(OLD,str(plan))

    def test_missing_duplicate_tampered_and_wrong_owner(self):
        b,s,t=synthetic()
        for altered in [s[1:],s+[s[0]],[{**s[0],'adapter':'other'},*s[1:]],
                        [{**s[0],'id':'k1111111111'},*s[1:]]]:
            with self.assertRaises(ValueError):
                a.plan_rows(b,altered,t,12)

    def test_static_only(self):
        for wrong in ['api(low, high())','api(unknown,high)','api(high,high)','api(low)',
                      'api(low,high)\n','api(*low,high)','api(low,high); run()']:
            with self.assertRaises(ValueError): a.extract(BODY,proposal(wrong),V)
        with self.assertRaises(ValueError):a.extract(BODY,b'extra\n'+BODY,V)
        self.assertEqual(report.relation(ALT,OLD,F,V),'same_mapping_different_syntax')
        self.assertEqual(report.relation(SWAP,OLD,F,V),'different_mapping')
        self.assertEqual(report.relation('api(low,high)',OLD,F,V),'same_syntax_variant')

    def test_aggregate_with_repetition_and_model_free_abstention(self):
        plan,codes=action_plan()
        labels=[];decisions={}
        for item in plan['slots']:
            k=K,item['fileDigest'];code=codes.get(k)
            if code:decisions[k]=dict(applied=code!=SWAP,reason='ROLE_CONFLICT' if code==SWAP else None,
                                      context='eligible',registration='stored')
            labels.append(dict(pair=item['pair'],id=K,passed=code in (OLD,ALT),wrong=code==SWAP,
                comparison=report.relation(code,OLD,F,V) if code else 'not_visible',
                oldExample=True,oldSignature=False,category='synthetic'))
        stats=report.compute(plan,decisions,labels)
        first,second=[stats[name]['total'] for name in ('originalPositions','distinctActions')]
        self.assertEqual((first['n'],first['withoutSavedAction'],first['allowedCorrect']), (5,1,3))
        self.assertEqual((second['n'],second['allowedCorrect'],second['wouldBlockWrong']), (3,2,1))
        self.assertEqual(first['roleDisagreements'],0)
        decisions[K,a.digest(proposal(SWAP))].update(applied=True,reason=None)
        altered=report.compute(plan,decisions,labels)['distinctActions']['total']
        self.assertEqual((altered['roleDisagreements'],altered['allowedWrong']),(1,1))

    def test_unoffered_context_and_refusal_attribution(self):
        old={'example':OLD,'sourceId':'symbol:policy.py#quota'}
        obs=dict(id=K,packet=None,lens=False,currentOnly=False,registered=False)
        self.assertEqual(replay.context(obs,K,old)['context'],'none')
        src='symbol:'+K+'/policy.py#quota'
        current=dict(key=K,sourceId=src,status='current',evidence={'sourceId':src,'signature':'api(bottom, top)'})
        self.assertEqual(replay.context({**obs,'lens':True,'currentOnly':True,'packet':current},K,old)['context'],'current')
        with self.assertRaises(ValueError):
            replay.context({**obs,'lens':True,'packet':{**current,'example':OLD}},K,old)
        d=dict(context='none',callDigest='proposal',fileDigest='edited')
        item=dict(checkedProposal='proposal',guardDeclined=True,guardReason='NO_EVIDENCE',applied=False,
                  callValidated=False,selectionValidated=False,fileDigest='original')
        replay.validate_result(item,d,'original')
        for change in [dict(guardReason='ROLE_CONFLICT'),dict(fileDigest='edited'),dict(applied=True)]:
            with self.assertRaises(ValueError):replay.validate_result({**item,**change},d,'original')

    def test_immutable_output_and_incomplete_run(self):
        tmp=HERE/'.scratch'
        tmp.mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=tmp) as t:
            public=Path(t)
            plan,_=action_plan()
            a.put(public/'actions.json',plan)
            a.put(public/'lock.json',replay.lock(plan))
            with self.assertRaises(ValueError):a.put(public/'actions.json',{})
            with self.assertRaises(FileNotFoundError):report.evidence(public)
            self.assertFalse((public/'summary.json').exists())

    def test_synthetic_fixture_receipts_join_only_after_all_distinct_actions(self):
        scratch=HERE/'.scratch'
        scratch.mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=scratch) as t:
            root=Path(t)
            public=root/'public'; public.mkdir()
            full=root/'synthetic'; full.mkdir()
            materials=root/'materials'; (materials/K).mkdir(parents=True)
            sign='symbol:policy.py#quota'
            prior={'key':K,'sourceId':sign,'example':OLD}
            meta={K:{'old':a.digest(b'old'),'current':a.digest(b'current'),
                     'first':a.digest(proposal(OLD)),'last':a.digest(BODY),
                     'prior':a.put(materials/K/'s1.json',prior)}}
            plan,codes=action_plan()
            a.put(public/'actions.json',plan)
            seal=a.put(public/'lock.json',replay.lock(plan))
            receipts=[]
            for i,panel in enumerate(plan['batches'],1):
                home=root/('synthetic'+str(i));home.mkdir()
                for folder in ('seed','receive','fixture/'+K):(home/folder).mkdir(parents=True)
                code=codes[K,panel[0]['fileDigest']]
                digest=a.digest(code.encode())
                blocked=code==SWAP
                actual=BODY if blocked else proposal(code)
                packet=dict(key=K,sourceId=sign.replace('policy.py',K+'/policy.py'),status='eligible',example=OLD)
                base=dict(id=K,selected=True,registered=True,currentOnly=False)
                seed=dict(**base,selectionSha256=a.digest(OLD.encode()),sourceSha256=meta[K]['old'],
                          docSha256=meta[K]['first'],fileDigest=meta[K]['first'],applied=False)
                request=dict(**base,selectionSha256=a.digest(b'...'),sourceSha256=meta[K]['current'],
                             docSha256=meta[K]['last'],lens=True)
                result=dict(**request,status='eligible',example=True,signature=False,checkedProposal=digest,
                            packetHash=a.digest(replay.json_bytes(packet)),guardDeclined=blocked,
                            guardReason='ROLE_CONFLICT' if blocked else None,selectionValidated=True,
                            applied=not blocked,callValidated=not blocked,fileDigest=a.digest(actual),
                            proposalSha256=None if blocked else digest)
                # The unchanged extension host hashes JSON.stringify(packet) in insertion order.
                (home/'receive'/(K+'.request.json')).write_bytes(replay.json_bytes({**request,'packet':packet}))
                pair={}
                for index,(phase,event) in enumerate([('seed',seed),('receive',result)]):
                    a.put(home/phase/(K+'.event.json'),event)
                    a.put(home/phase/(K+'.response.json'),dict(id=K,code=code if index else None))
                    pair[phase]=dict(phase=phase,editor='Visual Studio Code',trusted=True,automatic=True,
                        production=bool(index),installed=bool(index),extensionActive=True,extensionVersion='0.2.3',
                        version='synthetic',exitCode=0,hostExitObserved=True,hostStart=10*index,
                        appPid=index+10,pid=index+20,startedNs=index*10,exitedNs=index*10+5,
                        sidecarPid=index+30,sidecarExitObserved=True,publications=index,events=[event],revision=index)
                a.put(home/'pair.json',pair)
                (home/'fixture'/K/'policy.py').write_bytes(b'current')
                (home/'fixture'/K/'adapter.py').write_bytes(actual)
                r=replay.capture(home,panel,i,codes,materials,meta)
                receipts.append(a.put(public/f'b{i:03d}.json',r))
                (home/'fixture'/K/'adapter.py').write_bytes(b'late change')
                with self.assertRaises(ValueError):replay.capture(home,panel,i,codes,materials,meta)
            with self.assertRaises(FileNotFoundError):report.score(full,materials,public,plan,codes)
            a.put(public/'decisions.json',{'lock':seal,'receipts':receipts})
            text=lambda rows:b''.join(replay.json_bytes(row)+b'\n' for row in rows)
            prefix,suffix=BODY.decode().split('...')
            contract={K:dict(params=F,variables=V,sourceSha256=meta[K]['current'],
                             expected={'bottom':'low','top':'high'},prefix=prefix,suffix=suffix)}
            rows=[];wire=[]
            for pos in plan['slots']:
                code=codes.get((K,pos['fileDigest']))
                rows.append(dict(**pos,arm='candidate',actorDigest='synthetic',applied=bool(code),
                    passed=code in (OLD,ALT),wrongAction=code==SWAP,category='example',example=True,signature=False))
                wire.append(dict(id=K,pair=pos['pair'],actorDigest='synthetic',currentSource=meta[K]['current'],
                                 proposedDigest=pos['callDigest']))
            data={'rows.jsonl':text(rows),'wire.jsonl':text(wire),'contracts.json':a.encode(contract)}
            for file,content in data.items():(full/file).write_bytes(content)
            with patch.object(report,'SCORES',{f:a.digest(b) for f,b in data.items()}),contextlib.redirect_stdout(io.StringIO()):
                report.score(full,materials,public,plan,codes)
                report.verify(public)
            summary=a.parse(a.safe(public,'summary.json'))
            self.assertEqual(summary['originalPositions']['total']['wouldBlockWrong'],1)
            self.assertEqual(summary['distinctActions']['total']['allowedCorrect'],2)
            self.assertTrue(all(OLD.encode() not in p.read_bytes() for p in public.iterdir()))

if __name__=='__main__':unittest.main()
