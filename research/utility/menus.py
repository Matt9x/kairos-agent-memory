"""Validate and seal client evidence. Only authorized views go to the local inference process."""
from pathlib import Path
import argparse,json,hashlib
from prepare import tasks, emit, source, CLIENTS
from binding import declared,signature

def menus(index,cache,gates):
    rows={}
    for task in index:
        key=task['id']
        params=declared(source(task,'new',cache),task['symbol'])
        # No reference solution, old-on-new result, notes, cohort or sampling class.
        record={k:task[k] for k in ('id','repo','symbol','request','variables','oldCall')}
        record.update(sourceVersion=task['old']['tag'],targetVersion=task['new']['tag'],signature=signature(params))
        decisions={}
        for arm in ('m4','review'):
            clients={}
            for c in CLIENTS:
                packet=json.loads((gates/(key+'.'+arm+'.'+c+'.json')).read_bytes())
                assert (packet['id'],packet['client'],packet['arm'])==(key,c,arm)
                assert packet['hit']!=packet['hint']
                clients[c]=packet['hit']
            assert clients['node']==clients['python']
            decisions[arm]=clients
        record.update(decisions=decisions)
        rows[key]=record
    return rows

if __name__=='__main__':
    ap=argparse.ArgumentParser()
    ap.add_argument('split',choices=['development','test'])
    ap.add_argument('cache',type=Path)
    ap.add_argument('gates',type=Path)
    ap.add_argument('output',type=Path)
    args=ap.parse_args()
    view=menus([t for t in tasks() if t['split']==args.split],args.cache,args.gates)
    if args.output.exists():assert json.loads(args.output.read_bytes())==view
    else:emit(args.output,view)
    print(args.split,len(view),hashlib.sha256(args.output.read_bytes()).hexdigest())
