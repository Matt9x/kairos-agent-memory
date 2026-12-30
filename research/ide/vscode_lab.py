"""Two-process VS Code integration driver. Only generated fixtures and new profiles."""
from pathlib import Path
import argparse,hashlib,json,os,shutil,subprocess,sys,time,tempfile,zipfile
HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[1]
def load(path):
    return json.loads(path.read_bytes())
def put(path,value):
    with path.open('x',encoding='utf-8',newline='\n') as out:
        json.dump(value,out,indent=2)
        out.write('\n')
def sha(raw):return hashlib.sha256(raw).hexdigest()

def executable():
    if os.name!='nt':raise ValueError('This desktop harness currently targets Windows')
    path=Path(shutil.which('code.cmd')).parents[1]/'Code.exe'
    if not path.is_file():raise ValueError('VS Code unavailable')
    return path

def environment(home):
    env={k:v for k,v in os.environ.items() if k.upper() in {'PROGRAMFILES','PROGRAMFILES(X86)','PROGRAMDATA','WINDIR','PATH','SYSTEMROOT','SYSTEMDRIVE','NUMBER_OF_PROCESSORS','COMSPEC','PATHEXT','PROCESSOR_ARCHITECTURE','PUBLIC','ALLUSERSPROFILE'}}
    env.update(TEMP=str(home/'tmp'),TMP=str(home/'tmp'),HOME=str(home/'home'),USERPROFILE=str(home/'home'),
               APPDATA=str(home/'home/Roaming'),LOCALAPPDATA=str(home/'home/Local'))
    return env

def run_process(home,args,log,seconds,env=None):
    si=subprocess.STARTUPINFO()
    si.dwFlags|=subprocess.STARTF_USESHOWWINDOW
    si.wShowWindow=subprocess.SW_HIDE
    start=time.perf_counter()
    with (home/log).open('xb') as output:
        p=subprocess.Popen(args,env=env or environment(home),cwd=home,stdout=output,stderr=output,
            stdin=subprocess.DEVNULL,startupinfo=si,creationflags=subprocess.CREATE_NO_WINDOW)
        try:code=p.wait(timeout=seconds)
        except subprocess.TimeoutExpired:
            p.terminate()
            p.wait(timeout=20)
            raise RuntimeError('Test instance timed out') from None
    elapsed=round((time.perf_counter()-start)*1000,3)
    if code:raise RuntimeError(f'Isolated process failed: {log}, exit={code}')
    return p.pid,elapsed

def initialize(home,pack):
    home.mkdir(parents=True)
    for name in ('fixture','home','tmp','extensions','profile/User'):
        (home/name).mkdir(parents=True)
    put(home/'profile/User/settings.json',{
        'telemetry.telemetryLevel':'off','update.mode':'none','extensions.autoCheckUpdates':False,
        'extensions.autoUpdate':False,'extensions.ignoreRecommendations':True,
        'workbench.startupEditor':'none','window.restoreWindows':'none','files.hotExit':'off',
        'git.enabled':False,'editor.codeLens':True,'files.eol':'\n','files.autoSave':'off',
        'files.insertFinalNewline':False,'editor.formatOnSave':False,
    })
    # The dev driver is empty. It activates only the extension test harness when testing the installed VSIX.
    driver=home/'driver'
    driver.mkdir()
    put(driver/'package.json',dict(name='kairos-check',publisher='local-lab',version='0.0.1',
        engines={'vscode':'^1.95.0'},main='./empty.cjs',
        capabilities={'untrustedWorkspaces':{'supported':True}}))
    (driver/'empty.cjs').write_bytes(b'exports.activate=()=>({})')
    return home

def install(home,pack):
    exe=executable()
    entry=next(path for path in exe.parent.glob('*/resources/app/out/cli.js') if path.is_file())
    env=environment(home)
    env['ELECTRON_RUN_AS_NODE']='1'
    args=[str(exe),str(entry),'--user-data-dir='+str(home/'profile'),'--extensions-dir='+str(home/'extensions'),
          '--disable-telemetry','--disable-updates','--install-extension',str(pack/'kairos-call-memory.vsix')]
    run_process(home,args,'install.log',90,env)
    manifest=list((home/'extensions').glob('kairos-local.kairos-call-memory-*/package.json'))
    assert len(manifest)==1
    installed=manifest[0].parent
    for filename in (pack/'extension').rglob('*'):
        if filename.is_file():
            dest=installed/filename.relative_to(pack/'extension')
            if dest.name=='package.json' and dest.parent==installed:
                built=load(filename)
                actual=load(dest)
                assert all(actual[k]==v for k,v in built.items())
            else:assert filename.read_bytes()==dest.read_bytes()
    return True

def session(home,pack,phase,entries,bridge=None,observe=False,installed=False,inference=None):
    control={'phase':phase,'entries':entries,'observe':observe}
    if phase=='seed':
        control.update(node=shutil.which('node.exe'),python=sys.executable)
    if bridge:control['bridge']=str(bridge.resolve())
    if inference:control['inference']=inference
    (home/'control.json').write_text(json.dumps(control),encoding='utf-8')
    ext=home/'driver' if installed else pack/'extension'
    args=[str(executable()),'--user-data-dir='+str(home/'profile'),'--extensions-dir='+str(home/'extensions'),
          '--skip-release-notes','--skip-welcome','--disable-telemetry','--disable-updates','--disable-background-networking',
          '--disable-gpu','--new-window','--extensionDevelopmentPath='+str(ext),
          '--extensionTestsPath='+str(HERE/'extension-runner.cjs'),str(home/'fixture')]
    if not installed:args.append('--disable-extensions')
    # Per-process test switch for these isolated, generated fixtures only. No persistent setting, no user session.
    if phase!='restricted':args.append('--disable-workspace-trust')
    started=time.time_ns()
    pid,duration=run_process(home,args,'code-'+phase+'.log',1200 if bridge or inference else 180)
    exited=time.time_ns()
    result=load(home/('session-'+phase+'.json'))
    result.update(appPid=pid,appSessionMs=duration,installed=installed,startedNs=started,exitedNs=exited,exitCode=0)
    assert len(result['events'])==len(entries)
    return result

def copy_stage(home,materials,config,phase):
    entries=[]
    for item in config:
        key=item['id']
        assert len(key)==11 and key[0]=='k' and all(k in '0123456789abcdef' for k in key[1:])
        folder=home/'fixture'/key
        base=materials/key
        if phase=='s1':
            folder.mkdir()
            form=load(base/'s1.json')
            form['sourceId']=form['sourceId'].replace('symbol:policy.py#','symbol:'+key+'/policy.py#')
            arm=item['arm']
            form['mode']='current' if arm in ['current','mapped'] else 'symbol' if arm=='symbol' else 'binding'
            form['intent']='adapt' if arm=='mapped_plus' else 'auto'
            entries.append({'id':key,'form':form})
        else:
            assert folder.is_dir() and not folder.is_symlink()
            for file in ('policy.py','adapter.py'):
                assert (folder/file).read_bytes()==(base/'s1'/file).read_bytes()
            entries.append({'id':key,'task':load(base/'s2.json'),
                'format':'map' if item['arm'] in ('mapped','mapped_plus') else 'call'})
        for file in ('policy.py','adapter.py'):
            src=base/phase/file
            dst=folder/file
            if src.exists():shutil.copyfile(src,dst)
            else:
                assert phase=='s2' and file=='policy.py'
                dst.unlink()
    return entries

def paired(home,pack,materials,config,bridge=None,observe=False,installed=False,inference=None):
    initialize(home,pack)
    start=copy_stage(home,materials,config,'s1')
    a=session(home,pack,'seed',start)
    # Only after the whole first VS Code process exits do we expose the second source version.
    current=copy_stage(home,materials,config,'s2')
    if installed:install(home,pack)
    b=session(home,pack,'receive',current,bridge=bridge,observe=observe,installed=installed,inference=inference)
    # With telemetry off, env.sessionId coincided across physically distinct test processes.
    # Measure OS and extension-host processes, start timestamps and completed exit before new launch.
    assert a['pid']!=b['pid'] and a['appPid']!=b['appPid']
    assert a['exitedNs']<b['startedNs'] and a['hostStart']<b['hostStart']
    assert b['hostStart']>a['exitedNs']/1e6-1000
    assert a['extensionActive'] and b['extensionActive'] and b['production']==installed
    assert [e['id'] for e in a['events']]==[e['id'] for e in b['events']]
    result=dict(seed=a,receive=b)
    put(home/'pair.json',result)
    return result

if __name__=='__main__':
    ap=argparse.ArgumentParser()
    for k in ('out','pack','materials'):ap.add_argument('--'+k,type=Path,required=True)
    ap.add_argument('--installed',action='store_true')
    ap.add_argument('--restricted',action='store_true')
    ap.add_argument('--all',action='store_true')
    opts=ap.parse_args()
    home,pack,materials=opts.out.resolve(),opts.pack.resolve(),opts.materials.resolve()
    if opts.restricted:
        initialize(home,pack)
        install(home,pack)
        result=session(home,pack,'restricted',[],installed=True)
        print({k:result[k] for k in ['version','trusted','extensionActive']})
    else:
        ids=[r['id'] for r in load(materials/'index.json')['cases']] if opts.all else ['k6b83dfb67d','k0a71b8f91f','k4839fed4ba','kba621f7c13']
        result=paired(home,pack,materials,[dict(id=k,arm='binding') for k in ids],observe=True,installed=opts.installed)
        for k in ['seed','receive']:
            print(k,result[k]['version'],result[k]['pid'],len(result[k]['events']),'production',result[k]['production'])
        for e in result['receive']['events']:print(e['id'],e['status'],e['example'],e['signature'])
