"""Fast, offline integrity checks. Does not launch clients, read private source, or run a model."""
import argparse,json,hashlib
from pathlib import Path
from collections import Counter,defaultdict
from statistics import mean
import math

HERE=Path(__file__).resolve().parent
def data(path):return json.loads(path.read_bytes())
def lines(path):return [json.loads(s) for s in path.read_bytes().splitlines()]
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def check_totals(rows,arms):
    assert {r['arm'] for r in rows}==set(arms)
    for arm,z in arms.items():
        selected=[r for r in rows if r['arm']==arm]
        assert len(selected)==z['n']
        for key in ['passed','read','delivered','tokens','turns','priorVariable','invoked','stalePattern','reused','wrongReuse','input','output']:
            if key in z:assert sum(r[key] for r in selected)==z[key],(key,arm)
        expected=z['tokens']/z['passed'] if z['passed'] else None
        assert expected==z['perSuccess']
        if 'repoWeightedSuccess' in z:
            groups=defaultdict(list)
            for r in selected:groups[r['repo']].append(int(r['passed']))
            assert math.isclose(z['repoWeightedSuccess'],mean(mean(g) for g in groups.values()),abs_tol=1e-12)

def verify(evidence):
    assignments={'main':'test','dev':'development','dev0':'development','sensitivity':'sensitivity',
                 'live':'live','transfer':'transfer','live-followup':'live-followup','mapping':'mapping'}
    assert sha(HERE/'data'/'tasks.json')=='769a74ae75f30214674cff8dd4c0f5f6ce65fc1109c2dbb9e2c528f11ae00d46'
    total=0
    for folder,design in assignments.items():
        run=evidence/folder
        path=HERE/'data'/('order-'+design+'.json')
        planned=data(path)
        guard=data(run/'design.json')
        assert sha(path)==guard.get('design',guard.get('plan'))
        outputs=lines(run/'attempts.jsonl')
        scores=lines(run/'scored.jsonl')
        for item,response,result in zip(planned,outputs,scores,strict=True):
            assert all(response[k]==v for k,v in item.items())
            assert all(result[k]==item[k] for k in ('id','index','seed','model','client','arm'))
            assert result['tokens']==sum(c['input']+c['output'] for c in response['calls'])
            assert result['turns']==len(response['calls'])
            if response['code']:assert hashlib.sha256(response['code'].encode()).hexdigest()==response['outputHash']
        report=data(run/'summary.json')
        if folder=='sensitivity':
            for order in ('original','reverse'):
                check_totals([r for r in scores if r['order']==order],report['all'][order])
        else:check_totals(scores,report['arms'])
        for model,o in report.get('byModel',{}).items():
            check_totals([r for r in scores if r['model']==model],o.get('arms',o))
        total+=len(planned)
        print(folder,len(planned),'planned observations and token accounting verified')
    assert total==5452
    assert data(evidence/'main-check.json')['status']=='consistent'
    assert not data(evidence/'bindings-check.json')['disagreementIndices']
    rejects=data(evidence/'rejection-check.json')
    assert sorted(i for r in rejects['rows'] for i in r['indices'])==[i for i,r in enumerate(lines(evidence/'main/attempts.jsonl')) if not r['code']]
    attempts=lines(evidence/'main/attempts.jsonl')
    categories=Counter()
    for r in rejects['rows']:
        for idx in r['indices']:
            assert 0<=idx<len(attempts)
            assert attempts[idx]['outputHash']==r['outputHash']
            assert attempts[idx]['calls'][-1]['requestHash']==r['requestHash']
            assert r['matched']==(r['reason']!='unresolved')
            categories[r['reason']]+=1
    assert dict(categories)==rejects['counts']
    assert data(evidence/'repairs/verification.json')['baselineTasksPassing']==0
    assert data(evidence/'repairs/verification.json')['finalTasksPassing']==4
    order=data(HERE/'data/order-repairs.json')
    for entry in order:
        slot=entry['slot']
        result=data(evidence/'repairs/submissions'/(slot+'.json'))
        assert all(result[k]==v for k,v in entry.items())
        assert sha(evidence/'repairs/submissions'/(slot+'.patch'))==result['patchSha256']
        assert result['passed']==all(check['passed'] for check in result['hidden']['checks'])
    print('16 repair patches and check records verified')
    return total

if __name__=='__main__':
    ap=argparse.ArgumentParser()
    ap.add_argument('evidence',type=Path)
    args=ap.parse_args()
    verify(args.evidence.resolve())
