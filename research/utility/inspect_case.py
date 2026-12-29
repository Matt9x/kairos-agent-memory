"""Follow one frozen fact from the old release to the new one without importing upstream code."""
import argparse,json
from pathlib import Path
from prepare import tasks,source
from binding import project,declared,signature
from utility_oracle import verify

def compare(t,cache):
    text0=source(t,'old',cache)
    text1=source(t,'new',cache)
    old=project(text0,t['symbol'],t['oldCall'])
    new=project(text1,t['symbol'],t['oldCall'])
    if not verify(t,text0,t['oldCall'],era='old')['passed']:raise ValueError('Invalid original')
    refs=['https://github.com/'+t['repo']+'/blob/'+t[v]['sha']+'/'+t[v]['path'] for v in ('old','new')]
    return {'id':t['id'],'repository':t['repo'],'symbol':t['symbol'],
            'revisions':[t[k]['tag'] for k in ('old','new')],'sources':refs,
            'oldExample':t['oldCall'],'newReference':t['newCall'],
            'oldDeclaration':signature(declared(text0,t['symbol'])),
            'newDeclaration':signature(declared(text1,t['symbol'])),
            'oldProjection':json.loads(old) if old else None,'newProjection':json.loads(new) if new else None,
            'decision':'recheck' if old is None or old!=new else 'explicit binding matches',
            'priorCheckedOnCurrent':verify(t,text1,t['oldCall']),
            'scope':'Explicit parameter binding only. Do not infer recommended usage or preserved behavior.'}

if __name__=='__main__':
    ap=argparse.ArgumentParser()
    ap.add_argument('cache',type=Path)
    ap.add_argument('id',nargs='+')
    args=ap.parse_args()
    index={r['id']:r for r in tasks()}
    print(json.dumps([compare(index[k],args.cache) for k in args.id],ensure_ascii=False,indent=2))
