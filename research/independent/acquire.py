"""Read-only, opt-in acquisition of predeclared public releases. Never extract an archive."""
from __future__ import annotations
import argparse, collections, concurrent.futures, hashlib, io, json, re, time, urllib.request, urllib.error
from pathlib import Path
from zipfile import ZipFile, BadZipFile
from urllib.parse import urlsplit, quote

HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[1]

def read(p):return json.loads(p.read_bytes())
def sha(buf):return hashlib.sha256(buf).hexdigest()
def encode(v):return (json.dumps(v,ensure_ascii=False,sort_keys=True,indent=2)+'\n').encode()
def put(path,raw):
    if not isinstance(raw,bytes):raw=encode(raw)
    if path.exists():
        if path.read_bytes()!=raw:raise ValueError('changed_output')
    else:
        path.parent.mkdir(exist_ok=True,parents=True)
        with path.open('xb') as f:f.write(raw)

class Skip(Exception):pass

def check(condition,why):
    if not condition:raise Skip(why)

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kw):return None

def retrieve(url,cap):
    u=urlsplit(url)
    check(u.scheme=='https' and u.netloc in {'pypi.org','codeload.github.com','raw.githubusercontent.com'} and
          '..' not in u.path.split('/') and not u.query and not u.fragment,'bad_public_target')
    client=urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect())
    for attempt in range(3):
        try:
            req=urllib.request.Request(url,headers={'User-Agent':'Kairos-Public-Release-Study/1.0','Accept-Encoding':'identity'})
            with client.open(req,timeout=28) as stream:
                check(stream.status==200,'http_status')
                check(int(stream.headers.get('Content-Length','0'))<=cap,'oversize')
                data=stream.read(cap+1)
                check(0<len(data)<=cap,'oversize')
                return data
        except urllib.error.HTTPError as err:
            if err.code not in (408,425,429,500,502,503,504) or attempt==2:raise Skip('http_'+str(err.code)) from None
        except (OSError,urllib.error.URLError,ConnectionError,TimeoutError):
            if attempt==2:raise Skip('transport') from None
        time.sleep(1+3*attempt)
    raise Skip('no_response')

def dates(payload,repo,cutoffs):
    info=payload['info']
    fields=list((info.get('project_urls') or {}).values())+[info.get('home_page') or '']
    matches=[m.group(1).lower().removesuffix('.git') for url in fields if isinstance(url,str)
        and (m:=re.match(r'^https?://(?:www\.)?github\.com/([\w.-]+/[\w.-]+)(?:[/?#]|$)',url.strip(),re.I))]
    check(repo.lower() in matches,'unverified_owner')
    rows=[]
    for name,listings in payload['releases'].items():
        if not re.fullmatch(r'\d+(?:\.\d+){1,3}',name):continue
        times=sorted(f['upload_time_iso_8601'] for f in listings if not f.get('yanked') and 'upload_time_iso_8601' in f)
        if times:rows.append((tuple(map(int,name.split('.'))),name,times[0]))
    pair=[]
    for i,when in enumerate(cutoffs):
        possible=[r for r in rows if r[2][:10]<when]
        if not possible and i==0:possible=[r for r in rows if r[2][:10]<'2023-01-01']
        check(possible,'no_old_release' if i==0 else 'no_new_release')
        number,version,stamp=max(possible)
        if pair:check(number>prior and stamp>pair[0]['published'],'no_forward_release')
        pair.append(dict(version=version,published=stamp))
        prior=number
    return pair

def notice(z):
    names=[n for n in z.namelist() if n.count('/')==1 and
        re.fullmatch(r'(?i)(license|licence|copying)(\.rst|\.txt|\.md|\.mit|\.bsd)?',n.split('/')[1])]
    check(names,'no_license')
    for n in sorted(names):
        if z.getinfo(n).file_size>150000:continue
        b=z.read(n)
        s=' '.join(b.decode('utf-8','replace').lower().split())
        label=None
        if 'permission is hereby granted, free of charge' in s and 'the software is provided' in s:label='MIT'
        elif 'redistribution and use in source and binary forms' in s and 'this software is provided' in s:
            label='BSD-3-Clause' if 'endorse' in s else 'BSD-2-Clause'
        elif 'permission to use, copy, modify, and/or distribute this software' in s and 'as is' in s:label='ISC'
        elif 'apache license' in s and 'version 2.0' in s and 'limitations under the license' in s:label='Apache-2.0'
        if label and 'gnu general public license' not in s:
            return dict(license=label,licensePath=n.split('/')[1],licenseSha256=sha(b))
    raise Skip('unsupported_license')

def snapshot(folder,row,repo,era,plan,download):
    path=folder/(era+'.zip')
    ref=folder/(era+'.json')
    if ref.exists():
        data=read(ref)
        check(row.items()<=data.items() and hfile(path)==data['archiveSha256'] and repo==data['repo'],'release_drift')
        return data
    check(download,'unavailable')
    for pattern in plan['tagPatterns']:
        tag=pattern.format(version=row['version'],version_=row['version'].replace('.','_'))
        address=f'https://codeload.github.com/{repo}/zip/refs/tags/{tag}'
        try:raw=retrieve(address,plan['maxZip'])
        except Skip as err:
            if str(err)=='http_404':continue
            raise
        with ZipFile(io.BytesIO(raw)) as z:
            check(re.fullmatch(b'[a-f0-9]{40}',z.comment) and len(z.filelist)<=35000,'commit_or_members')
            check(sum(f.file_size for f in z.infolist())<=200*1024**2,'expanded_size')
            check(len(set(z.namelist()))==len(z.namelist()),'duplicates')
            check(all(re.fullmatch(r'[^/]+/.+',s) or re.fullmatch(r'[^/]+/',s) for s in z.namelist()),'root')
            data=dict(**row,repo=repo,tag=tag,commit=z.comment.decode(),archiveSha256=sha(raw),**notice(z))
        put(path,raw);put(ref,data)
        return data
    raise Skip('no_exact_tag')

def hfile(path):
    with path.open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()

def one(record,base,plan,download):
    index=record['index'];pkg=record['distribution'];repo=record['repo']
    folder=base/f'p{index:03}'
    stage='metadata'
    try:
        check(re.fullmatch(r'[\w-]+/[\w.-]+',repo) and re.fullmatch(r'[\w.-]+',pkg),'name')
        check(repo.split('/')[0].lower() not in plan['excluded']['owners'],'prior_owner')
        meta=folder/'dates.json'
        if meta.exists():
            pair=read(meta)
        else:
            check(download,'unavailable')
            payload=json.loads(retrieve(f'https://pypi.org/pypi/{pkg}/json',16*1024**2))
            pair=dates(payload,repo,plan['cutoffs'])
            put(meta,pair)
        entry={**record}
        for stage,info in zip(('old','new'),pair,strict=True):
            entry[stage]=snapshot(folder,info,repo,stage,plan,download)
        check(entry['old']['commit']!=entry['new']['commit'],'same_commit')
        return {**entry,'accepted':True}
    except (Skip,BadZipFile,KeyError,ValueError,EOFError) as e:
        reason=str(e) if isinstance(e,Skip) else type(e).__name__
        return {**record,'accepted':False,'stage':stage,'reason':reason}

def main():
    ap=argparse.ArgumentParser()
    ap.add_argument('--cache',type=Path,required=True)
    ap.add_argument('--out',type=Path,required=True)
    ap.add_argument('--download',action='store_true')
    ap.add_argument('--workers',type=int,default=4)
    a=ap.parse_args()
    plan=read(HERE/'source-plan.json')
    for file,pin in plan['excluded']['inputSha256'].items():
        check(hfile(ROOT/file)==pin,'exclusion_manifest_changed')
    items=[dict(index=i,**t) for i,t in enumerate(plan['candidates'],1)]
    if not a.download:
        manifest=read(a.out)
        check(manifest['plan']==hfile(HERE/'source-plan.json'),'plan')
        for row,entry in zip(items,manifest['projects'],strict=True):
            check(row.items()<=entry.items(),'identity')
            if entry['accepted']:
                check(one(row,a.cache,plan,False)==entry,'cache_mismatch')
        print('pinned input cache matches')
        return
    with concurrent.futures.ThreadPoolExecutor(max_workers=min(5,max(1,a.workers))) as pool:
        results=[]
        for i,r in enumerate(pool.map(lambda t:one(t,a.cache,plan,True),items),1):
            results.append(r)
            if i%10==0:print('checked',i,'accepted',sum(x['accepted'] for x in results),flush=True)
    put(a.out,dict(plan=hfile(HERE/'source-plan.json'),projects=results))
    print('results',collections.Counter(x.get('reason','accepted') for x in results))

if __name__=='__main__':main()
