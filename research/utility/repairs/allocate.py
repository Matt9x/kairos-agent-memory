"""Materialize bounded same-repository repair tasks. Keep this directory out of participant inputs."""
from __future__ import annotations
import asyncio, json, hashlib, sys, subprocess, io, zipfile, tempfile
from pathlib import Path
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent))
from prepare import sdk,emit,clean_env,ROOT
import time

def member(commit,path):
    return subprocess.check_output(['git','show',commit+':'+path],cwd=ROOT,env=clean_env())
def export(commit,slot):
    archive=subprocess.check_output(['git','archive','--format=zip',commit],cwd=ROOT,env=clean_env())
    with zipfile.ZipFile(io.BytesIO(archive)) as z:
        for name in z.namelist():
            assert not name.startswith('/') and '..' not in name and '\\' not in name
        z.extractall(slot)
async def handoff(t,base,arm,tmp):
    old=t['sourceRevision']
    note=t['groundedReference']
    if arm=='none':return None
    if arm=='version':return {'version':old[:7],'maintenanceNote':note}
    with tempfile.TemporaryDirectory(dir=tmp) as d:
        zone=Path(d).resolve()
        repo=zone/'work'
        repo.mkdir()
        subprocess.run(['git','init','-q'],check=True,cwd=repo,env=clean_env())
        ref=t['sourceId'].split(':')[1].split('#')[0]
        file=repo/ref
        file.parent.mkdir(parents=True)
        file.write_bytes(member(old,ref))
        async with sdk('node',repo,zone/'memory.db',base if arm=='m4' else None) as call:
            recorded=await call('memory_remember',dict(statement='kissue '+note,claimId='history',sources=[t['sourceId']]))
            assert recorded['eligible']
            file.write_bytes(member(t['base'],ref))
            recalled=await call('memory_recall',dict(query='kissue'))
            if recalled['hits']:
                assert len(recalled['hits'])==1 and not recalled['staleHints']
                assert recalled['hits'][0]['statement']=='kissue '+note
                return {'version':old[:7],'maintenanceNote':note}
            assert len(recalled['staleHints'])==1 and note not in json.dumps(recalled)
            output={'reviewRequired':True,'source':t['sourceId']}
            if arm=='review':
                # Expose a pointer only. No stale text, reference patch or test assertions.
                observed=await call('memory_reconcile',dict(mode='review',claimId='history',statement='kissue '+note))
                assert observed['evidence']['required']==[t['sourceId']]
                output['reviewGuide']='Verify the cited symbol in the current checkout before editing. Update only what this issue requires.'
            return output

async def setup(dest,m4):
    dest.mkdir()
    assert not (dest/'node_modules').exists()
    tasks={r['id']:r for r in json.loads((HERE/'tasks.json').read_bytes())}
    assert len(tasks)==4
    order=json.loads((HERE.parent/'data/order-repairs.json').read_bytes())
    commit=next(iter(tasks.values()))['base']
    for name in ('package.json','package-lock.json'):
        (dest/name).write_bytes(member(commit,name))
    for row in order:
        s=time.perf_counter()
        t=tasks[row['id']]
        slot=dest/row['slot']
        slot.mkdir()
        export(commit,slot)
        memo=await handoff(t,m4,row['arm'],dest)
        brief=dict(request=t['request'],scope=t['scope'],trigger=t['trigger'],allowedFiles=t['allowedFiles'],handoff=memo)
        emit(slot/'issue.json',brief)
        print(row['slot'],hashlib.sha256((slot/'issue.json').read_bytes()).hexdigest(),round(time.perf_counter()-s,2),flush=True)

if __name__=='__main__':asyncio.run(setup(Path(sys.argv[1]).resolve(),Path(sys.argv[2]).resolve()))
