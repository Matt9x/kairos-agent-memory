"""Verify the participant manifest and summarize the one-project maintenance track."""
import argparse,json,hashlib
from pathlib import Path
HERE=Path(__file__).resolve().parent
def read(path):
    return json.loads(path.read_bytes())

def summarize(results):
    totals={}
    reports=[]
    tasks={t['id']:t for t in read(HERE/'tasks.json')}
    for item in read(HERE.parent/'data/order-repairs.json'):
        slot=item['slot']
        response=read(results/(slot+'.json'))
        assert all(response[k]==v for k,v in item.items())
        assert response['base']==tasks[item['id']]['base']
        patch=(results/(slot+'.patch')).read_bytes()
        assert hashlib.sha256(patch).hexdigest()==response['patchSha256']
        changes=patch.decode('utf8').splitlines()
        assert changes[:2]==['--- a/src/workspace/memoryService.ts','+++ b/src/workspace/memoryService.ts']
        hidden=response['hidden']
        if response['compiled']:
            assert hidden['id']==item['id']
            assert len(hidden['checks'])==4
            assert all(c['passed'] for c in hidden['checks'])==response['passed']
        reg=response['regression']
        d=totals.setdefault(item['arm'],dict(n=0,compile=0,tasksPassed=0,primaryChecks=0,neighbors=0,
                                           regressionPasses=0,regressionTests=0,completeRegressions=0))
        d['n']+=1
        d['compile']+=int(response['compiled'])
        d['tasksPassed']+=int(response['passed'])
        if hidden:
            for c in hidden['checks']:
                if c['passed']: d['primaryChecks' if c['role']=='primary' else 'neighbors']+=1
        if reg:
            d['regressionPasses']+=reg.get('pass',0)
            d['regressionTests']+=reg.get('tests',0)
            d['completeRegressions']+=int(reg.get('ok',False))
        reports.append(response)
    return dict(arms=totals,tasks=len(tasks),repos=1,
                uniquePatches=len({row['patchSha256'] for row in reports}),rows=reports)

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('results',type=Path)
    p.add_argument('output',type=Path)
    args=p.parse_args()
    summary=summarize(args.results)
    with args.output.open('x',encoding='utf8',newline='\n') as f:
        json.dump(summary,f,indent=2,ensure_ascii=False)
        f.write('\n')
    print('unique patches',summary['uniquePatches'])
    for arm,total in summary['arms'].items():print(arm,total)
