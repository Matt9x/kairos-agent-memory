"""Reconstruct the small adapter-measurement cache from exported gate reports.
This does not simulate upstream calls. Use prepare.py for an independent replay.
"""
from pathlib import Path
import argparse,json
from prepare import emit, tasks

if __name__=='__main__':
    ap=argparse.ArgumentParser()
    ap.add_argument('evidence',type=Path)
    ap.add_argument('cache',type=Path)
    args=ap.parse_args()
    args.cache.mkdir(exist_ok=False)
    seen=set()
    for split in ('main','dev'):
        for data in json.loads((args.evidence/split/'gates.json').read_bytes())['rows']:
            task=data['id']
            if task in seen:raise ValueError('duplicate')
            seen.add(task)
            for name,clients in data['cli'].items():
                assert name in ('m4','review') and sorted(clients)==['node','python']
                for client,r in clients.items():
                    assert (task,name,client)==(r['id'],r['arm'],r['client'])
                    emit(args.cache/(task+'.'+name+'.'+client+'.json'),r)
            fields=('id','repo','split','control','fileSame','signatureSame','validOldNow','oracle','inspectMs','projectionSame','relativeMove')
            emit(args.cache/(task+'.check.json'),{k:data[k] for k in fields})
    assert seen=={t['id'] for t in tasks()}
    print('Restored',len(seen),'measurement sets from saved observations.')
