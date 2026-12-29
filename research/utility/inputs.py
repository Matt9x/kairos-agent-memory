"""Check an existing public source cache, or opt in to downloading exactly the manifest inputs."""
import argparse
import hashlib
import json
import re
from pathlib import Path
from urllib.request import urlopen
from urllib.parse import quote
from prepare import tasks
from binding import load_pinned


def manifest():
    files={}
    for task in tasks():
        repo=task['repo']
        if not re.fullmatch(r'[\w.-]+/[\w.-]+',repo):raise ValueError('repo')
        for era in ('old','new'):
            record=task[era]
            for license_file in (True,False):
                name=record['licensePath' if license_file else 'path']
                key=(record['sha'],name)
                expected=record['licenseSha256' if license_file else 'sha256']
                if key in files:assert expected==files[key][3]
                files[key]=repo,record,license_file,expected
    return files


def verify_all(root,download=False):
    count=0
    for (commit,name),(repo,record,license_file,expected) in sorted(manifest().items()):
        try:
            load_pinned(root,record,license_file=license_file)
        except FileNotFoundError:
            if not download:raise
            # The fixed tasks manifest, commit IDs, allowed file paths and hashes were checked.
            url=f'https://raw.githubusercontent.com/{repo}/{commit}/{quote(name)}'
            with urlopen(url,timeout=45) as stream:
                raw=stream.read(16*1024*1024+1)
            if len(raw)>16*1024*1024 or hashlib.sha256(raw).hexdigest()!=expected:raise ValueError('input mismatch')
            dest=root/commit/name
            dest.parent.mkdir(parents=True,exist_ok=True)
            with dest.open('xb') as f:f.write(raw)
            load_pinned(root,record,license_file=license_file)
        count+=1
    return count


if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('cache',type=Path)
    p.add_argument('--download',action='store_true',help='read missing public blobs from GitHub without credentials')
    arg=p.parse_args()
    print('verified',verify_all(arg.cache,arg.download),'distinct source and license files')
