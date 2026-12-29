"""Grade manually inspected, in-scope TypeScript submissions in disposable copies.
No Git writes to a participant checkout. Run only after reviewing each submission.
"""
import argparse, difflib, hashlib, io, json, os, re, shutil, subprocess, sys, time, zipfile
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
from allocate import HERE, ROOT, clean_env, emit

def digest(data):
    return hashlib.sha256(data).hexdigest()

def grade(row):
    slot=directory/row['slot']
    spec=cases[row['id']]
    target=spec['allowedFiles'][0]
    data=(slot/target).read_bytes()
    brief=(slot/'issue.json').read_bytes()
    original=baseline[target]
    changed=sorted([key for key,raw in baseline.items() if not (slot/key).is_file() or raw!=(slot/key).read_bytes()])
    unknown=[f for f in slot.rglob('*') if f.is_file() and f.relative_to(slot).as_posix() not in {*baseline,'issue.json'}]
    if unknown or changed!=[target]:raise ValueError('unexpected changed files in '+row['slot'])
    assert (slot/target).resolve().is_relative_to(slot.resolve())
    out=directory/'graded'/row['slot']
    out.mkdir(parents=True)
    for filename,raw in baseline.items():
        dst=out/filename
        assert dst.resolve().is_relative_to(out.resolve())
        dst.parent.mkdir(parents=True,exist_ok=True)
        dst.write_bytes(data if filename==target else raw)
    patch=''.join(difflib.unified_diff(original.decode().splitlines(True),data.decode().splitlines(True),
                    fromfile='a/'+target,tofile='b/'+target))
    patchpath=directory/'results'/(row['slot']+'.patch')
    patchpath.write_bytes(patch.encode())
    tmp=out/'tmp'
    tmp.mkdir()
    fx=row['id']+'.mjs'
    shutil.copyfile(HERE/fx,tmp/fx)
    env=dict(clean_env(),TEMP=str(tmp),TMP=str(tmp),TMPDIR=str(tmp))
    def run(command,**kw):
        return subprocess.run([shutil.which('node'),*map(str,command)],capture_output=True,cwd=out,env=env,timeout=180,
                              encoding='utf8',errors='replace',**kw)
    compiler=directory/'node_modules/typescript/bin/tsc'
    before=time.perf_counter()
    checks=run([compiler,'-p','tsconfig.json','--pretty','false'])
    result=dict(**row,base=spec['base'],briefSha256=digest(brief),patchSha256=digest(patch.encode()),sourceSha256=digest(data),
        compiled=checks.returncode==0,hidden=None,passed=False,regression=None,
        additions=sum(s.startswith('+') and not s.startswith('+++') for s in patch.splitlines()),
        removals=sum(s.startswith('-') and not s.startswith('---') for s in patch.splitlines()))
    if result['compiled']:
        r=run(['--disable-warning=ExperimentalWarning','tmp/'+fx])
        hidden=json.loads(r.stdout)
        assert hidden['id']==row['id'] and len(hidden['checks'])==4
        assert hidden['passed']==(r.returncode==0)==all(c['passed'] for c in hidden['checks'])
        result.update(hidden=hidden,passed=hidden['passed'])
        built=run([compiler,'-p','tsconfig.test.json','--pretty','false'])
        regression={'compiled':built.returncode==0}
        if not built.returncode:
            prior=run(['--disable-warning=ExperimentalWarning','--test','--test-reporter=tap','--test-concurrency=2',
                *['dist-test/tests/'+name+'.test.js' for name in ('bound-review','workspace-service-review','mcp-server','cli')]])
            rowCounts=dict(re.findall(r'^# (tests|pass|fail|skipped|cancelled) (\d+)\s*$',prior.stdout,re.M))
            assert len(rowCounts)==5 and int(rowCounts['tests'])>0
            regression.update({k:int(v) for k,v in rowCounts.items()})
            regression['ok']=prior.returncode==0 and regression['pass']==regression['tests']
            (directory/'graded'/(row['slot']+'.tap')).write_text(prior.stdout,encoding='utf8')
        result.update(regression=regression)
    else:
        (directory/'graded'/(row['slot']+'.compile.txt')).write_text(checks.stdout,encoding='utf8')
    result['evaluationSeconds']=round(time.perf_counter()-before,3)
    emit(directory/'results'/(row['slot']+'.json'),result)
    print(row['slot'],'build',result['compiled'],'hidden',result['passed'],'regression',result['regression'],flush=True)

if __name__=='__main__':
    ap=argparse.ArgumentParser()
    ap.add_argument('directory',type=Path)
    ap.add_argument('--reviewed',nargs='+',required=True)
    ap.add_argument('--jobs',type=int,default=1)
    args=ap.parse_args()
    directory=args.directory.resolve()
    (directory/'results').mkdir(exist_ok=True)
    cases={r['id']:r for r in json.loads((HERE/'tasks.json').read_bytes())}
    order=json.loads((HERE.parent/'data/order-repairs.json').read_bytes())
    assert set(args.reviewed).issubset({r['slot'] for r in order})
    commit=next(iter(cases.values()))['base']
    archive=subprocess.check_output(['git','archive','--format=zip',commit],cwd=ROOT,env=clean_env())
    with zipfile.ZipFile(io.BytesIO(archive)) as fp:
        baseline={k:fp.read(k) for k in fp.namelist() if not k.endswith('/')}
    with ThreadPoolExecutor(max_workers=args.jobs) as pool:
        list(pool.map(grade,[r for r in order if r['slot'] in args.reviewed]))
