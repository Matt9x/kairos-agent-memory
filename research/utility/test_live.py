"""Local transport smoke tests using explicit scripted choices, excluded from inference."""
import argparse,asyncio,tempfile
from pathlib import Path
from live import live_episode
from prepare import tasks

class Script:
    def __init__(self,actions): self.actions=iter(actions)
    def ask(self,prompt,allowed,seed):
        action=next(self.actions)
        assert action in allowed
        return action, 'api(x)' if action=='write' else '', dict(input=1,output=1,end='smoke-only')

async def check(cache,m4):
    samples={t['id']:t for t in tasks() if t['split']=='development'}
    with tempfile.TemporaryDirectory() as root:
        for client in ['node','python']:
            for key,arm,actions in [
                ('sci-01','review',['recall','inspect','write']),
                ('sci-02','review',['recall','reuse']),
                ('sci-02','m4',['recall','inspect','write']),
                ('sci-02','m4',['inspect','write']),
                ('sci-01','none',['inspect','write']),('sci-02','current',['write'])]:
                row=dict(client=client,arm=arm,seed=123)
                r=await live_episode(samples[key],row,Script(actions),cache,m4,Path(root))
                assert r['delivered']==r['reused']==('reuse' in actions)
                assert r['offered']==(arm in ['review','m4'])
                assert r['invoked']==(r['recallMs']>0)==('recall' in actions)
                assert r['hint']==(r['invoked'] and not r['delivered'])
                assert r['read']==('inspect' in actions or arm=='current')
                assert (r['writeMs']>0)==r['offered']
                assert (r['code']==samples[key]['oldCall'])==r['reused']
                print(client,key,arm,'/'.join(actions),'ok',flush=True)

if __name__=='__main__':
    args=argparse.ArgumentParser()
    args.add_argument('cache',type=Path)
    args.add_argument('baseline',type=Path)
    opts=args.parse_args()
    asyncio.run(check(opts.cache.resolve(),opts.baseline.resolve()))
