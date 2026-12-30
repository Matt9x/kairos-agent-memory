"""Small capability check on generated data. Not part of the external experiment."""
import argparse, json, sys, shutil
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
from provider import episode
from model_io import Engine, MODELS
from acquire import sha,put

def main(a):
    home=a.out.resolve()
    home.mkdir(parents=True)
    repo=home/'fixture';key='k12345678ab'
    adapter=b'# kairos: k12345678ab\ndef adapt(api, take, collection):\n    return ...\n'
    source=b'def quota(items, *, capacity):\n    return items[:capacity]\n'
    for name,data in [('adapter.py',adapter),('policy.py',source)]:put(repo/key/name,data)
    engine=Engine(a.host,list(MODELS)[a.index])
    try:
        print('active',engine.name,engine.warm(),flush=True)
        for i,client in enumerate(a.clients):
            for kind in a.cases:
                start={'target':'quota','request':'Take a prefix from collection, using take to set how many elements to keep.',
                       'variables':['take','collection']}
                if kind=='changed':start.update(status='changed',signature='api(items, *, capacity)')
                if kind=='eligible':start.update(status='eligible',prior='api(collection, capacity=take)')
                ticket=dict(key=key,marker=sha((client+kind).encode())[:12],docSha256=sha(adapter),
                            sourceSha256=sha(source),lines=[0,2],signature='api(items, *, capacity)',open=start)
                run=episode(client,engine,8881,ticket,repo,home/(client+'-'+kind),a.hint)
                info=run['run']
                print(client,kind,info['exit'],info['ms'],info['steps'],info['calls'],info['errors'],run['stop'],
                      run['error'],[t['inputTokens'] for t in run['turns']],
                      [(x['name'],x['decision']) for x in run['events']],bool(run['proposal']),flush=True)
    finally:engine.unload()
if __name__=='__main__':
    ap=argparse.ArgumentParser()
    ap.add_argument('--host',type=Path,required=True)
    ap.add_argument('--out',type=Path,required=True)
    ap.add_argument('--clients',nargs='+',default=['opencode','codex'])
    ap.add_argument('--cases',nargs='+',default=['changed','none','eligible'])
    ap.add_argument('--hint',action='store_true')
    ap.add_argument('--index',type=int,default=0)
    main(ap.parse_args())
