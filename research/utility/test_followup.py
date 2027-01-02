"""Transport checks for the routing diagnostic. Scripted actions are never scored as model output."""
import argparse, asyncio, tempfile
from types import SimpleNamespace
from pathlib import Path
from prepare import tasks
from live_diagnostic import play
from followup_score import grade

class Script:
    def __init__(self,answers):
        self.answers=iter(answers)
    def ask(self,prompt,allowed,seed):
        a=next(self.answers)
        assert a in allowed
        return a,'api(value)' if a=='write' else '',dict(input=1,output=1,end='smoke-only',requestMs=1)

async def test(cache,gates):
    index={t['id']:t for t in tasks() if t['split']=='development'}
    with tempfile.TemporaryDirectory() as tmp:
        args=SimpleNamespace(cache=cache,run=Path(tmp))
        for client in ['node','python']:
            for arm,key,plan in [
                ('optional','sci-01',['recall','inspect','write']),
                ('optional','sci-02',['recall','reuse']),
                ('optional','sci-01',['inspect','write']),
                ('current','sci-02',['write']),
                ('prefetch','sci-01',['write']),
                ('prefetch','sci-02',['reuse'])]:
                r=dict(client=client,arm=arm,seed=0,index=-1,recallFirst=(client=='node'),model='scripted',id=key)
                history=await play(index[key],r,Script(plan),args)
                score=grade(index[key],history,cache,gates)
                assert score['requested']==('recall' in plan)
                assert score['invoked']==(score['requested'] or arm=='prefetch')
                assert score['passed']==('reuse' in plan)
                print(client,arm,key,plan,'pass',flush=True)

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('cache',type=Path)
    p.add_argument('gates',type=Path)
    opts=p.parse_args()
    asyncio.run(test(opts.cache,opts.gates))
