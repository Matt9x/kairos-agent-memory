"""Score-free action extraction from the first fixed allocation and submitted files."""
from pathlib import Path
from hashlib import sha256
from collections import defaultdict
import json
import keyword
import math
import re
import stat
import zipfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent if (HERE.parent / 'replication/rep_desktop.py').is_file() else HERE.parent / 'qualified/research'
ORDER = 'bf675272244723c7b2fcb4cfbab457efa7afc5195d6754fca7ff6345843e200a'
INDEX = '2a8c35d823b3e4a82c50938ae70daf051e15d655f93ea819290f65b45f03d41b'
SUBMITTED = '36f76020114a7469d83de45c8e9d03b1ad277a71d534b7f33a44f4e1f0e59c92'
PACKAGE = '3692aaed7418adefb3458297790cc2054d3e5ef2ab24f4dda410a1115f222408'
RUNNERS = {
    'replication/rep_desktop.py':'48a73ba6a8ff81a8e57509945a33b6f3ec127633ec2589311fd234ad254eb907',
    'replication/guarded.cjs':'91a638c017899e557e2397fd8e51458c5d52766963ca195b21b67ef093483b65',
    'independent/desktop.py':'13a11e79f1fb67443a02fe7aff817de7bf64d24b5256e22e7c2b91169fb89b04',
    'ide/vscode_lab.py':'dcd950e5cd43327b2b6c494f6811b6d828540bd45365d709f2c6866a3013f053',
}

def need(ok, reason):
    if not ok:
        raise ValueError(reason)

def digest(raw):
    return sha256(raw).hexdigest()

def encode(data):
    return (json.dumps(data, ensure_ascii=True, sort_keys=True, indent=2)+'\n').encode()

def unique(items):
    result = dict(items)
    need(len(result)==len(items),'duplicate JSON field')
    return result

def parse(raw):
    return json.loads(raw,object_pairs_hook=unique)

def safe(base, name, expected=None):
    root = base.resolve(strict=True)
    p = root / name
    need(not Path(name).is_absolute() and '..' not in Path(name).parts,'invalid relative input')
    need(p.resolve(strict=True)==p and p.is_relative_to(root),'linked input')
    info = p.lstat()
    need(stat.S_ISREG(info.st_mode) and info.st_size<=16*1024*1024,'invalid input')
    raw = p.read_bytes()
    need(len(raw)==info.st_size and (expected is None or digest(raw)==expected),'input digest mismatch')
    return raw

def put(path,data):
    raw = encode(data)
    if path.exists():
        need(safe(path.parent,path.name)==raw,'refusing to replace prior output')
    else:
        stage=path.with_suffix('.pending')
        with stage.open('xb') as f:
            f.write(raw)
        stage.rename(path)
    return digest(raw)

def scripts():
    return {name:digest(safe(HERE,name)) for name in ('PLAN.zh-CN.md','actions.py','replay.py','report.py')}

def verify_pack(pack):
    from io import BytesIO
    raw=safe(pack,'kairos-call-memory.vsix',PACKAGE)
    with zipfile.ZipFile(BytesIO(raw)) as archive:
        entries=[n for n in archive.namelist() if n.startswith('extension/') and not n.endswith('/')]
        physical=[p.relative_to(pack).as_posix() for p in (pack/'extension').rglob('*') if p.is_file()]
        need(sorted(entries)==sorted(physical),'VSIX payload set')
        for n in entries:
            need(archive.read(n)==safe(pack,n),'VSIX staged payload differs')
    need(parse(safe(pack,'extension/package.json'))['version']=='0.2.3','wrong VSIX')

def syntax(code,variables):
    """Pure token grammar. Values and formal names are never executed."""
    need(isinstance(code,str) and len(code)<=2048,'invalid submission')
    match=re.fullmatch(r'api[ \t]*\(([a-zA-Z0-9_,= \t]*)\)',code)
    need(match,'outside simple call grammar')
    parts=match[1].strip().split(',') if match[1].strip() else []
    if parts and not parts[-1].strip():
        parts.pop()
    positions,named=[],{}
    for part in parts:
        fields=[f.strip() for f in part.split('=')]
        need(len(fields) in (1,2) and all(f.isascii() and f.isidentifier() and not keyword.iskeyword(f)
            and f!='__debug__' for f in fields),'invalid local or formal')
        if len(fields)==1:
            need(not named,'late positional')
            positions.append(fields[0])
        else:
            need(fields[0] not in named,'duplicate keyword')
            named[fields[0]]=fields[1]
    values=positions+list(named.values())
    need(len(set(values))==len(values) and sorted(values)==sorted(variables),'wrong input set')
    return positions,named

def extract(template,saved,variables):
    need(template.count(b'...')==1,'unexpected placeholder')
    if template==saved:
        return None
    pre,post=template.split(b'...')
    need(pre and post and saved.startswith(pre) and saved.endswith(post),'surrounding bytes changed')
    code=saved[len(pre):-len(post)].decode('utf8')
    syntax(code,variables)
    return code

def allocation():
    return parse(safe(ROOT,'independent/order.json',ORDER))

def assign(groups,limit):
    need(type(limit) is int and 1<=limit<=20,'invalid batch limit')
    if not groups:
        return []
    # Give repeated actions distinct sessions even when there are fewer batches than tasks.
    n=max(max(len(v) for v in groups.values()),math.ceil(sum(map(len,groups.values()))/limit))
    panels=[[] for _ in range(n)]
    for key in sorted(groups,key=lambda k:(-len(groups[k]),k)):
        order=sorted(range(n),key=lambda i:(len(panels[i]),i))
        for pos,sha in zip(order,sorted(groups[key])):
            panels[pos].append({'id':key,'fileDigest':sha})
    for panel in panels:
        panel.sort(key=lambda x:x['id'])
        need(0<len(panel)<=limit and len({x['id'] for x in panel})==len(panel),'duplicate task in a batch')
    return panels

def plan_rows(blocks,submissions,templates,limit):
    by_slot={(b['pair'],k):b for b in blocks for k in b['ids']}
    need(sum(len(b['ids']) for b in blocks)==len(by_slot),'duplicate allocation')
    seen=set()
    codes={}
    groups=defaultdict(set)
    rows=[]
    for item in submissions:
        need(set(item)=={'pair','id','adapter','sha256'},'unexpected submitted fields')
        k=item['id']; slot=(item['pair'],k)
        need(slot in by_slot and slot not in seen,'unexpected or duplicate submitted file')
        seen.add(slot)
        block=by_slot[slot]
        if block['arm']!='candidate':
            continue
        body=item['adapter'].encode('utf8')
        file_sha=digest(body)
        need(file_sha==item['sha256'],'unverified submitted file')
        code=extract(templates[k]['body'],body,templates[k]['variables'])
        if code is not None:
            groups[k].add(file_sha)
            identity=(k,file_sha)
            need(codes.setdefault(identity,code)==code,'submission collision')
        rows.append({'pair':slot[0],'id':k,'client':block['client'],'hint':block['hint'],'seed':block['seed'],
                     'fileDigest':file_sha,'callDigest':digest(code.encode()) if code is not None else None})
    need(seen==set(by_slot),'missing submitted file')
    rows.sort(key=lambda x:(x['pair'],x['id']))
    return {'schema':'seen-actions/1','batchLimit':limit,'slots':rows,'batches':assign(groups,limit)}, codes

def project(full,materials,pack,limit):
    for name,lock in RUNNERS.items():
        safe(ROOT,name,lock)
    verify_pack(pack)
    blocks=allocation()
    records=parse(safe(materials,'index.json',INDEX))
    # Use only byte fingerprints. Do not read the sampling label or old-claim classification.
    meta={r['key']:{n:r[n] for n in ('first','last','old','current','prior','brief')} for r in records}
    need(set(meta)=={k for b in blocks if b['arm']=='candidate' for k in b['ids']},'fixture population')
    templates={}
    for k,rec in meta.items():
        need(re.fullmatch(r'k[0-9a-f]{10}',k),'bad task ID')
        for name,field in [('s1/adapter.py','first'),('s1/policy.py','old'),('s2/policy.py','current'),('s1.json','prior')]:
            safe(materials,k+'/'+name,rec[field])
        body=safe(materials,k+'/s2/adapter.py',rec['last'])
        info=parse(safe(materials,k+'/s2.json',rec['brief']))
        need(info['id']==info['key']==k and info['placeholder']=='...','wrong fixture')
        templates[k]={'body':body,'variables':info['variables']}
    source=safe(full,'submissions.jsonl',SUBMITTED)
    plan,codes=plan_rows(blocks,(parse(x) for x in source.splitlines()),templates,limit)
    return plan,codes,meta
