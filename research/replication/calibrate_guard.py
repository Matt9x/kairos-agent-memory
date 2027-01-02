"""Post-hoc integration preflight only, on five already measured projects from study one."""
import argparse,sys,collections
from pathlib import Path
HERE=Path(__file__).resolve().parent
OLD=HERE.parent/'independent'
sys.path[:0]=[str(OLD),str(HERE)]
from acquire import put,read,hfile,check
import materials,score # First-study data only, including its fixed independent oracle.
import rep_runner,score_rep

IDS=['k144c3f654c','k45357f4c03','k9ee75c39e9','k240cc278ab','k7f94c39395']

def calibration(a):
    check(materials.HERE==OLD and score_rep.materials.HERE==OLD and __debug__,'wrong_cohort')
    check(hfile(a.materials/'index.json')==hfile(OLD/'material-index.json'),'fixture')
    check(hfile(a.guarded/'kairos-call-memory.vsix')==a.digest,'package')
    rep_runner.rep_desktop.LOCK=a.digest
    a.cold=True;a.last=None
    a.plan=a.run/'preflight-order.json';a.releases=OLD/'dates.json'
    pairs=[]
    for client,arms in [('codex',['guarded','candidate','current']),('opencode',['current','candidate','guarded'])]:
        for arm in arms:pairs.append(dict(pair=len(pairs)+1,client=client,arm=arm,hint=False,seed=91011,ids=IDS))
    if a.grade:
        check(read(a.plan)==pairs,'plan')
        data=score.heldout(a.cache)
        sample={k:data[k] for k in IDS}
        rows,subs,wire,sessions=score_rep.grade(a.run,sample,a.plan,a.releases,True)
        score_rep.export(a.run/'calibration',rows,subs,wire,sessions,sample)
        for block in pairs:
            group=[r for r in rows if r['pair']==block['pair']]
            print(block['client'],block['arm'],len(group),{k:sum(e[k] for e in group)
                for k in ('passed','wrongAction','guardDeclined','conflict','fallback','tokens')})
    else:
        check(not a.run.exists(),'new_run')
        put(a.plan,pairs)
        rep_runner.execute(a)
if __name__=='__main__':
    p=argparse.ArgumentParser()
    for n in ('materials','guarded','pack','run','baseline','host','cache'):
        p.add_argument('--'+n,type=lambda s:Path(s).resolve(),required=True)
    p.add_argument('--grade',action='store_true')
    p.add_argument('--digest',required=True)
    calibration(p.parse_args())
