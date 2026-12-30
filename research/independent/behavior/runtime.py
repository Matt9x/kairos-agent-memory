"""Behavior acceptance against pinned, trusted local libraries only."""
from __future__ import annotations
from pathlib import Path
from importlib import metadata
import argparse,base64,collections,contextlib,hashlib,io,json,os,sys,warnings
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE));sys.path.insert(0,str(HERE.parent))
from acquire import sha,read,put,check,hfile
import materials as dataset,recheck
import probes_data,probes_text,probes_misc
PROBES={**probes_data.CASES,**probes_text.CASES,**probes_misc.CASES}
ALLOWED={**probes_data.ALLOWED,**probes_text.ALLOWED,**probes_misc.ALLOWED}
PARTIAL={9}
LOCK=HERE/'versions.json'

def environment(folder):
    check(sys.flags.isolated and sys.dont_write_bytecode and __debug__,'use_-I_-B_without_optimization')
    folder=folder.resolve()
    folder.mkdir(parents=True)
    for key in list(os.environ):
        if key.upper() not in {'WINDIR','SYSTEMROOT','SYSTEMDRIVE','COMSPEC','PATH','PATHEXT',
          'PROGRAMFILES','PROGRAMFILES(X86)','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE','PROGRAMDATA'}:
            del os.environ[key]
    for key in ('HOME','USERPROFILE','LOCALAPPDATA','APPDATA','TEMP','TMP','TMPDIR','XDG_CACHE_HOME','JUPYTER_CONFIG_DIR',
                 'IPYTHONDIR','MPLCONFIGDIR'):
        os.environ[key]=str(folder)
    os.environ.update(OPENBLAS_NUM_THREADS='1',OMP_NUM_THREADS='1',MKL_NUM_THREADS='1',MPLBACKEND='Agg',
                       PYTHONDONTWRITEBYTECODE='1',JUPYTER_NO_CONFIG='1',FSSPEC_CONFIG_DIR=str(folder/'empty'))
    os.chdir(folder)
    def local(event,args):
        if event in ('socket.connect','socket.bind','socket.sendto','socket.getaddrinfo'):
            raise RuntimeError('No network')
    sys.addaudithook(local)

def versions():
    result=[]
    for key,t in dataset.catalog().items():
        p=t['parent']
        if p not in PROBES:continue
        pkg=dataset.P[p]
        dist=metadata.distribution(pkg['distribution'])
        name=t['newPath'].removeprefix('src/').removeprefix('lib/')
        file,=[x for x in dist.files if x.as_posix()==name]
        data=file.locate().read_bytes()
        check(file.hash.mode=='sha256' and len(data)==file.size and
              base64.urlsafe_b64encode(hashlib.sha256(data).digest()).decode().rstrip('=')==file.hash.value,'modified_install')
        result.append(dict(id=key,parent=p,distribution=pkg['distribution'],release=pkg['new']['version'],
                     installed=dist.version,module=name,sha256=sha(data),releaseHash=t['newSha'],
                     match='byte-identical' if sha(data)==t['newSha'] else
                     'normalized-LF' if sha(data.replace(b'\r\n',b'\n'))==t['newSha'] else 'compatibility',
                     status='partial' if p in PARTIAL else 'scored',allowed=ALLOWED[p]))
    check(len(result)==18==len(PROBES)==len(ALLOWED),'unassigned')
    return dict(rows=result,python=sys.version.split()[0],
        probes={f.name:hfile(f) for f in sorted(HERE.glob('probes*.py'))})

def probe(t,expression):
    p=t['parent'];variables=list(t['wording']['roles'].values())
    if expression=='...':return dict(accepted=False,reason='unfilled',calls=0,alerts=[])
    try:
        positions,names=recheck.parse_call(expression,variables)
        destinations=recheck.destinations(expression,variables,t['newParams'])
    except recheck.Invalid:destinations=None
    if not destinations or not set(destinations)<=set(ALLOWED[p]) or (
            p in probes_misc.RESTRICTED and destinations!=probes_misc.RESTRICTED[p]):
        return dict(accepted=False,reason='not_permitted',calls=0,alerts=[])
    calls=0
    def invoke(trusted,**inputs):
        nonlocal calls
        check(set(variables)<=set(inputs) and (p==64 or len(inputs)==len(variables)),'fixture_inputs')
        args=[inputs[v] for v in positions]
        kw={key:inputs[v] for key,v in names.items()}
        calls+=1
        return trusted(*args,**kw)
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter('always')
        with contextlib.redirect_stdout(io.StringIO()),contextlib.redirect_stderr(io.StringIO()):
            try:
                n=PROBES[p](invoke)
                check(n>=3 and calls==n,'incomplete_reference')
                status='ok'
            except AssertionError:status='behavior_mismatch'
            except (ValueError,TypeError,AttributeError,KeyError,IndexError,ArithmeticError) as e:status=type(e).__name__
        alerts=sorted({item.category.__name__ for item in caught})
    return dict(accepted=status=='ok',reason=status,calls=calls,alerts=alerts)

def controls(catalog):
    trial=[]
    for key,t in catalog.items():
        if t['parent'] not in PROBES:continue
        m=dataset.make(t)
        good=probe(t,m['target'])
        check(good['accepted'],'bad_reference_'+str(t['parent']))
        row=dict(id=key,parent=t['parent'],positive=good)
        if t['category']=='migration':row['old']=probe(t,m['host']['example'])
        trial.append(row)
    return trial

def grade(home,archive):
    specs=dataset.catalog()
    rows=recheck.records(home/'rows.jsonl')
    files=recheck.records(home/'submissions.jsonl')
    out=[];counts=collections.Counter()
    for index,row in rows.items():
        key=row['id'];t=specs[key];pid=t['parent']
        if pid not in PROBES:continue
        sub=files[index];text=sub['adapter']
        check(sub['sha256']==row['fileDigest']==sha(text.encode()),'edited_output')
        prefix,suffix=dataset.make(t)['last'].decode().split('...')
        check(text.startswith(prefix) and text.endswith(suffix),'edited_boundaries')
        result=probe(t,text[len(prefix):-len(suffix)])
        out.append(dict(id=key,pair=row['pair'],arm=row['arm'],client=row['client'],hint=row['hint'],
            seed=row['seed'],category=row['category'],fileDigest=row['fileDigest'],partial=pid in PARTIAL,
            static=row['passed'],applied=row['applied'],**result))
        counts[key]+=1
    check(len(counts)==18 and set(counts.values())=={40},'incomplete_census')
    put(archive/'results.jsonl',b''.join((json.dumps(item,separators=(',',':'))+'\n').encode() for item in out))
    totals=[]
    for cli in ('codex','opencode','all'):
        for hint in (False,True):
            for arm in ('none','date','m4','candidate','current'):
                sample=[v for v in out if (cli=='all' or v['client']==cli) and v['arm']==arm and v['hint']==hint and not v['partial']]
                totals.append(dict(client=cli,arm=arm,hint=hint,n=len(sample),passed=sum(r['accepted'] for r in sample),
                    applied=sum(r['applied'] for r in sample),disagree=sum(r['accepted']!=r['static'] for r in sample),
                    reasons=collections.Counter(r['reason'] for r in sample)))
    put(archive/'summary.json',dict(scored=680,partial=40,descriptions=totals))
    print('checked 680 outcomes and 40 partial observations')

def main(args):
    environment(args.scratch)
    pins=versions()
    if args.freeze:put(LOCK,pins)
    check(read(LOCK)==pins,'changed_local_build')
    positive=controls(dataset.catalog())
    put(args.out/'controls.json',positive)
    print('references',len(positive),'groups',sum(i['positive']['calls'] for i in positive))
    if args.input:grade(args.input,args.out)

if __name__=='__main__':
    p=argparse.ArgumentParser()
    for key in ('input','out','scratch'):p.add_argument('--'+key,type=lambda n:Path(n).resolve(),required=key!='input')
    p.add_argument('--freeze',action='store_true')
    main(p.parse_args())
