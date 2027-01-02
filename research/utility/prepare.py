"""Offline two-client replay. Read only public text verified against the frozen manifest.
This module never executes project Python. Only the two operator-selected Kairos builds run.
"""
import argparse, asyncio, contextlib, functools, hashlib, json, os, re, shutil, subprocess, sys, tempfile, time
from pathlib import Path
from binding import declared, load_pinned, project, signature
from utility_oracle import verify

HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[1]
TASKS=HERE/'data'/'tasks.json'
PIN='769a74ae75f30214674cff8dd4c0f5f6ce65fc1109c2dbb9e2c528f11ae00d46'
CLIENTS=('node','python')
def tasks():
    assert hashlib.sha256(TASKS.read_bytes()).hexdigest()==PIN
    return json.loads(TASKS.read_bytes())

def emit(path,data):
    b=json.dumps(data,ensure_ascii=False,sort_keys=True,indent=2).encode()+b'\n'
    with path.open('xb') as f:
        f.write(b)

def elapsed(start):
    return round(1000*(time.perf_counter()-start),3)

def clean_env():
    return {**{k:v for k,v in os.environ.items() if k.upper() in
        {'SYSTEMROOT','PATH','WINDIR','USERPROFILE','HOME','TMP','TEMP','LOCALAPPDATA','APPDATA','PATHEXT','COMSPEC','SYSTEMDRIVE'}},
        'GIT_CONFIG_NOSYSTEM':'1','GIT_CONFIG_GLOBAL':os.devnull,'GIT_TERMINAL_PROMPT':'0'}

def source(task,era,cache):
    data=load_pinned(cache,task[era])
    return data.decode('utf-8-sig')

@contextlib.asynccontextmanager
async def sdk(client,repo,db,baseline):
    exe=shutil.which('node')
    server=(baseline if baseline else ROOT)/'dist/mcp/server.js'
    assert exe and server.is_file()
    if client=='node':
        command=[exe,'--disable-warning=ExperimentalWarning',str(HERE/'sdk.mjs'),str(repo),str(db)]
        if baseline: command.append(str(server))
        p=await asyncio.create_subprocess_exec(*command,env=clean_env(),cwd=repo,stdin=-1,stdout=-1,stderr=-3,limit=1024*1024)
        try:
            line=await asyncio.wait_for(p.stdout.readline(),60)
            if not line or json.loads(line)!={'ready':True}: raise ValueError('node_client_start')
            async def call(name,args):
                p.stdin.write((json.dumps({'name':name,'payload':args})+'\n').encode())
                await p.stdin.drain()
                line=await asyncio.wait_for(p.stdout.readline(),60)
                if not line:raise ValueError('node_client_call')
                return json.loads(line)
            yield call
        finally:
            p.stdin.close()
            try: await asyncio.wait_for(p.wait(),15)
            except TimeoutError: p.kill(); await p.wait()
            if p.returncode:raise ValueError('node_client_exit')
    else:
        from mcp import ClientSession, StdioServerParameters
        from mcp.client.stdio import stdio_client
        p=StdioServerParameters(command=exe,args=['--disable-warning=ExperimentalWarning',str(server),
            '--repo',str(repo),'--db',str(db),'--scope','fixture'],cwd=repo,env=clean_env())
        with open(os.devnull,'w') as err:
            async with stdio_client(p,errlog=err) as streams:
                async with ClientSession(*streams) as connection:
                    info=await connection.initialize()
                    assert info.server_info.version==('0.2.0' if baseline else '0.3.0-dev.0')
                    assert {'memory_recall','memory_remember'} <= {t.name for t in (await connection.list_tools()).tools}
                    async def call(name,args):
                        reply=await asyncio.wait_for(connection.call_tool(name,args),60)
                        assert not reply.is_error and reply.structured_content['ok']
                        assert len(reply.content)==1 and json.loads(reply.content[0].text)==reply.structured_content
                        return reply.structured_content
                    yield call

def make_evidence(t,era,cache,arm):
    # The only fact available to the producer, in either era, is the old example.
    text=source(t,era,cache)
    if arm=='m4':
        return text
    if arm=='review':
        return project(text,t['symbol'],t['oldCall'])
    raise ValueError('arm')

async def replay(t,cache,arm,client,base,scratch):
    with tempfile.TemporaryDirectory(prefix='episode-',dir=scratch) as directory:
        loc=Path(directory).resolve()
        repo=loc/'workspace'
        repo.mkdir()
        subprocess.run(['git','init','-q'],env=clean_env(),cwd=repo,check=True,timeout=15)
        file=repo/('upstream.py' if arm=='m4' else 'binding.json')
        anchor=('symbol:upstream.py#'+t['symbol']) if arm=='m4' else 'file:binding.json'
        # Versions are pinned by SHA-256, remapped to a stable file name to isolate structural change.
        statement='kcprior '+t['oldCall']
        st=time.perf_counter()
        async with sdk(client,repo,loc/'store.db',base if arm=='m4' else None) as call:
            opened=elapsed(st)
            start=time.perf_counter()
            old=make_evidence(t,'old',cache,arm)
            if old is None:raise ValueError('invalid_old_evidence')
            file.write_bytes(old.encode())
            answer=await call('memory_remember',dict(claimId='record',policy='grounded',statement=statement,sources=[anchor]))
            assert answer['eligible'] and answer['status']=='confirmed'
            write=elapsed(start)
            start=time.perf_counter()
            fresh=make_evidence(t,'new',cache,arm)
            if fresh is None: file.unlink()
            else: file.write_bytes(fresh.encode())
            result=await call('memory_recall',{'query':'kcprior','limit':5})
            read=elapsed(start)
            hits,hints=result['hits'],result['staleHints']
            assert result['syncSummary'] is not None
            assert len(hits)+len(hints)==1
            if hits:
                assert hits[0]['claimId']=='record' and hits[0]['statement']==statement
            else:
                assert hints[0]['claimId']=='record' and set(hints[0])=={'claimId','status','blockers'}
                assert statement not in json.dumps(result) and t['oldCall'] not in json.dumps(result)
        return dict(id=t['id'],arm=arm,client=client,hit=bool(hits),hint=bool(hints),
                    initMs=opened,writeMs=write,observeMs=read,gitSyncMs=result['syncSummary']['durationMs'])

def check(t,cache):
    for era in ('old','new'):
        load_pinned(cache,t[era],license_file=True)
    old,new=[source(t,k,cache) for k in ['old','new']]
    assert verify(t,old,t['oldCall'],era='old')['passed']
    assert verify(t,new,t['newCall'])['passed']
    previous=verify(t,new,t['oldCall'])
    old_params=declared(old,t['symbol'])
    st=time.perf_counter()
    params=signature(declared(source(t,'new',cache),t['symbol']))
    inspect_ms=elapsed(st)
    assert len(params)<2600
    current=project(new,t['symbol'],t['oldCall'])
    prior=project(old,t['symbol'],t['oldCall'])
    assert prior is not None
    return dict(id=t['id'],split=t['split'],repo=t['repo'],control=t['control'],
                fileSame=old==new,signatureSame=signature(old_params)==params,
                validOldNow=previous['passed'],oracle=previous['reason'],inspectMs=inspect_ms,
                projectionSame=prior==current,relativeMove=t['old']['path']!=t['new']['path'])

async def run(opts):
    cache=opts.cache.resolve()
    root=opts.output.resolve()
    root.mkdir(exist_ok=True,parents=True)
    scratch=root/'temp'
    scratch.mkdir(exist_ok=True)
    index=sorted(tasks(),key=lambda t:t['split'])
    if opts.phase!='all': index=[t for t in index if t['split']==opts.phase]
    if opts.limit: index=index[:opts.limit]
    for t in index:
        if not re.fullmatch(r'[a-zA-Z0-9_-]+',t['id']): raise ValueError('bad_id')
        result=check(t,cache)
        path=root/(t['id']+'.check.json')
        if not path.exists():emit(path,result)
        else:
            saved=json.loads(path.read_bytes())
            assert all(v==saved[k] for k,v in result.items() if k!='inspectMs')
    print('validated',len(index),'tasks',flush=True)
    if opts.check_only:return
    base=opts.baseline.resolve()
    info=subprocess.check_output(['git','-C',str(base),'rev-parse','HEAD'],text=True).strip()
    assert info=='d0f44e056bb1820eb2be623e4bd8ef6d55fe1e28'
    assert not subprocess.check_output(['git','-C',str(base),'status','--porcelain','--untracked-files=no'])
    sem=asyncio.Semaphore(opts.jobs)
    async def one(i,t):
        async with sem:
            start=time.perf_counter()
            for arm in (('m4','review') if i%2==0 else ('review','m4')):
                results=[]
                for client in (CLIENTS if i%4<2 else CLIENTS[::-1]):
                    file=root/(t['id']+'.'+arm+'.'+client+'.json')
                    if not file.exists():
                        data=await replay(t,cache,arm,client,base,scratch)
                        emit(file,data)
                    results.append(json.loads(file.read_bytes()))
                assert results[0]['hit']==results[1]['hit'],t['id']
            print(t['id'],'both clients',elapsed(start),flush=True)
    await asyncio.gather(*(one(i,t) for i,t in enumerate(index)))

if __name__=='__main__':
    args=argparse.ArgumentParser()
    for name in ['cache','baseline','output']: args.add_argument('--'+name,type=Path,required=True)
    args.add_argument('--jobs',type=int,default=2)
    args.add_argument('--phase',choices=['all','development','test'],default='all')
    args.add_argument('--limit',type=int)
    args.add_argument('--check-only',action='store_true')
    asyncio.run(run(args.parse_args()))
