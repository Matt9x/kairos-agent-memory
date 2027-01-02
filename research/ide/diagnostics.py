"""Post hoc, offline checks of fetching opportunity and failures. Never filter headline scores."""
import json, statistics, collections, argparse
from pathlib import Path

def compute(rows,first_ids):
    pairs=collections.defaultdict(dict)
    for r in rows:pairs[r['id'],r['model'],r['seed']][r['arm']]=r
    result={}
    for name,keep in [('all',lambda r:True),('migration',lambda r:r['category']=='migration'),
                      ('extraMigrations',lambda r:r['category']=='migration' and r['id'] not in first_ids)]:
        data=[p for p in pairs.values() if keep(p['push'])]
        d={}
        for arm in ['no_context','discretionary','forced','push']:
            a=[p[arm] for p in data]
            d[arm]=dict(n=len(a),passes=sum(r['passed'] for r in a),
                firstActions=dict(collections.Counter(r['steps'][0]['action'] for r in a)),
                reasons=dict(collections.Counter(r['reason'] for r in a)))
        d['parsableOnly']={}
        for arm in ['no_context','forced']:
            subset=[p for p in data if all(p[k]['steps'][-1]['action']=='write' for k in ['push',arm])]
            d['parsableOnly'][arm]=dict(n=len(subset),push=sum(p['push']['passed'] for p in subset),
                                       reference=sum(p[arm]['passed'] for p in subset))
        result[name]=d
    result['promptParity']={
        k:sum(p['push'][k]==p['forced'][k] for p in pairs.values()) for k in
        ('inputTokens','packetHash','fileDigest','passed')}
    result['promptParity']['requestHash']=sum(
        p['push']['steps'][-1]['requestHash']==p['forced']['steps'][-1]['requestHash'] for p in pairs.values())
    result['pairedBlocks']=[]
    for model,seed in sorted({(r['model'],r['seed']) for r in rows}):
        subset=[p for (_,m,s),p in pairs.items() if m==model and s==seed]
        result['pairedBlocks'].append(dict(model=model,seed=seed,pairs=len(subset),
            elapsedDeltaMs=statistics.fmean(p['push']['elapsedMs']-p['forced']['elapsedMs'] for p in subset),
            deliveryDeltaMs=statistics.fmean(p['push']['deliveryMs']-p['forced']['deliveryMs'] for p in subset)))
    return result

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    for k in ['vscode','effects','out']:parser.add_argument('--'+k,type=Path,required=True)
    args=parser.parse_args()
    ids={json.loads(x)['id'] for x in args.vscode.read_bytes().splitlines()}
    data=compute([json.loads(x) for x in args.effects.read_bytes().splitlines()],ids)
    with args.out.open('x',encoding='utf8',newline='\n') as f:
        json.dump(data,f,indent=2)
        f.write('\n')
