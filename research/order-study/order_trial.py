"""Small crossed mechanism diagnostic. Never changes the source studies or their results."""
import argparse,collections,itertools,json,random,re,sys,time
from pathlib import Path
HERE=Path(__file__).resolve().parent
REP=HERE.parent/'replication'
sys.path[:0]=[str(REP),str(HERE.parent/'independent')]
import replication,rep_schedule as tasks,rep_runner as runner,materials
from acquire import hfile,read,put,sha,check,encode
ALIGNED=('aligned','shifted')
ARMS=('current','guarded')
SEEDS=(96101,96102)
GUIDANCE=(' Prefer explicit keyword arguments for all inputs. Match each local variable by its meaning. '
          'The order of the inputs is arbitrary.')
ORDER=HERE/'order.json'
PROMPTS=HERE/'order-prompts.json'
LOCK=HERE/'seal.json'
FILES=('order_trial.py','order_score.py','PROTOCOL.zh-CN.md','order-prompts.json','order.json','ORDER-PLAN.zh-CN.md','check_order.py')
PARENTS={4,5,13,25,49,101}

def plan():
    bank=read(PROMPTS)
    catalog=materials.catalog()
    check(len(bank)==6 and {row['parent'] for row in bank.values()}==PARENTS,'study_size')
    for key,row in bank.items():
        t=catalog[key]
        check(row['parent']==t['parent'] and len(t['newParams'])==3 and
              all(kind=='both' and required for _,kind,required in t['newParams']),'signature')
        expected=[t['wording']['roles'][name] for name,_,_ in t['newParams']]
        check(row['aligned']==expected and row['shifted']==expected[1:]+expected[:1]
              and set(row['clauses'])==set(expected),'permutation')
        target={p[0] for p in t['newParams']}
        for kind in ALIGNED:
            prompt=wording(row,kind,True)
            words=re.findall(r'[A-Za-z_]\w*',prompt)
            check([w for w in words if w in expected]==row[kind] and not (set(words)&target)
                  and prompt.isascii() and '\n' not in prompt and 'api(' not in prompt,'prompt')
    return bank

def wording(t,kind,named):
    return ' '.join([t['intro'],*(t['clauses'][k] for k in t[kind])])+(GUIDANCE if named else '')

def condition(block):
    return '-'.join([block['clauses'],block['listing'],'named' if block['named'] else 'plain'])

def brief(m,t,b):
    return {**m,'variables':t[b['listing']],'request':wording(t,b['clauses'],b['named'])}

def allocation(bank):
    rng=random.Random(202612319)
    design=[]
    for client in tasks.CLIENTS:
        cells=list(itertools.product(ARMS,ALIGNED,ALIGNED,(False,True)))
        rng.shuffle(cells)
        for si,seed in enumerate(SEEDS):
            ids=sorted(bank,key=lambda k:sha(f'{client}/{seed}/{k}'.encode()))
            for period,(arm,clauses,listing,named) in enumerate(cells if si==0 else cells[::-1],1):
                design.append(dict(client=client,seed=seed,pair=len(design)+1,period=period,arm=arm,
                                   clauses=clauses,listing=listing,named=named,hint=False,ids=ids))
    check(len(design)==64 and len({(r['client'],r['seed'],r['arm'],condition(r)) for r in design})==64,'cells')
    return design

def files(templates,bank,base,create):
    tasks.preflight(templates)
    digests={}
    for clauses,listing,named in itertools.product(ALIGNED,ALIGNED,(False,True)):
        b=dict(clauses=clauses,listing=listing,named=named)
        folder=base/condition(b)
        for k,question in bank.items():
            for leaf in ('s1.json','s1/policy.py','s1/adapter.py','s2.json','s2/policy.py','s2/adapter.py'):
                path=folder/k/leaf
                original=templates/k/leaf
                data=encode(brief(read(original),question,b)) if leaf=='s2.json' else original.read_bytes()
                if create:put(path,data)
                check(path.is_file() and not path.is_symlink() and path.read_bytes()==data,'changed_fixture')
                digests[path.relative_to(base).as_posix()]=sha(data)
    if create:put(base/'index.json',digests)
    check(len(digests)==288 and read(base/'index.json')==digests,'index')
    return hfile(base/'index.json')

def seal():
    check(replication.seal()==read(REP/'seal.json'),'replication')
    return dict(schema='word-order-1',prior=hfile(REP/'seal.json'),counts=dict(assignments=384,restarts=64),
        control=runner.desktop.LOCK,guarded=runner.rep_desktop.LOCK,
        files={p:hfile(HERE/p) for p in FILES},model=runner.MODEL,weights=runner.MODELS[runner.MODEL])

def main(a):
    check(__debug__,'assertions')
    bank=plan()
    design=allocation(bank)
    if a.freeze:put(ORDER,design)
    check(read(ORDER)==design,'allocation')
    artifact=files(a.templates,bank,a.materials,a.freeze)
    runner.desktop.verify_pack(a.pack)
    runner.rep_desktop.verify_pack(a.guarded)
    fixed=dict(**seal(),fixtures=artifact)
    if a.freeze:
        check(not LOCK.exists(),'already_frozen')
        put(LOCK,fixed)
    check(read(LOCK)==fixed,'seal')
    print('locked',hfile(LOCK),fixed['counts'],flush=True)
    if a.freeze or a.check:return
    check(a.host and read(a.host)['version']=='0.40.23' and a.run,'host')
    check(all(v._program().is_file() for v in runner.provider.CLIENTS.values()),'client_version')
    a.plan=ORDER;a.releases=REP/'dates.json';a.cold=True
    parent=a.materials
    receipt=runner.ready(a)
    a.run.mkdir(parents=True,exist_ok=True)
    put(a.run/'design.json',dict(**receipt,cold=True,lock=hfile(LOCK)))
    engine=runner.Engine(a.host,runner.MODEL)
    try:
        for b in design:
            if (a.run/'pause').exists():break
            home=a.run/('p%03d'%b['pair'])
            if (home/'complete.json').exists():
                check(read(home/'complete.json')['receipt']==hfile(home/'pair.json'),'pair_drift')
                continue
            check(seal()=={k:v for k,v in fixed.items() if k!='fixtures'},'runner_change')
            a.materials=parent/condition(b)
            runner.run_pair(a,b,engine)
    finally:engine.unload()

if __name__=='__main__':
    p=argparse.ArgumentParser()
    for k in ('host','run','templates','materials','pack','guarded'):
        p.add_argument('--'+k,type=lambda s:Path(s).resolve(),required=k not in ('host','run'))
    g=p.add_mutually_exclusive_group()
    g.add_argument('--freeze',action='store_true');g.add_argument('--check',action='store_true')
    main(p.parse_args())
