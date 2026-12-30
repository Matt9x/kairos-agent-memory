"""Prepare old and new fixtures from sealed release bytes. No model or product imports."""
from pathlib import Path
import argparse,ast,collections,hashlib,keyword,random,re,sys,warnings
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE));sys.path.insert(0,str(HERE.parent/'utility'))
import inventory as inv
from inventory import PROJECTS,archive,form_code,rank
from acquire import read,sha,put,check,hfile,encode,retrieve,quote,Skip
from utility_oracle import verify
import recheck

ROSTER='d20f702230fd54ec4a2c05dd048f5f81744f1d2e76be8ffcb8351fe865d35d34'
WORDING='084a05dfc7dbe2ce88252c25212cfcd31e3f43273ac69ef55ae43fcc71aa200b'
COUNT=32
P={t['index']:t for t in PROJECTS}

def catalog():
    check(hfile(HERE/'roster.json')==ROSTER,'roster')
    check(hfile(HERE/'wording.json')==WORDING,'wording')
    table=read(HERE/'roster.json'); labels=read(HERE/'wording.json')
    result={}
    for row,t in zip(table['selected'],labels,strict=True):
        check(t['parent']==row['parent'],'wrong_subject')
        check(set(t)=={'parent','prior','roles','request'},'unexpected_data')
        project=P[row['parent']]
        check(project['repo']==row['repo'],'wrong_repo')
        before,current=t['prior'],t['roles']
        for form,mapping in ((row['oldForm'],before),(row['newForm'],current)):
            check(set(mapping)==set(form[0]+form[1]) and len(mapping)==len(set(mapping.values())),'wrong_slots')
            check(all(v.isidentifier() and v.isascii() and v not in ('self','cls','api','__debug__')
                      and not keyword.iskeyword(v) for v in mapping.values()),'bad_variable')
        if row['category']=='transfer':
            check(not set(current.values())&set(before.values()),'transfer_overlap')
        else:
            check(all(before[k]==current[k] for k in set(current)&set(before)),'changed_shared_role')
        formals={a[0] for field in ('oldParams','newParams') for a in row[field]}
        words=set(re.findall(r'[A-Za-z_]\w*',t['request']))
        check(set(current.values())<=words and not words&formals and
              not formals.intersection(list(current.values())+list(before.values())),'prompt_cue')
        check(not {w.casefold() for w in words}&{p.casefold() for p in formals},'case_cue')
        check(not re.search(r'(?:api\s*\(|[{}\r\n]|\bmigrat\w+|\bprevious\b)',t['request'],re.I),'task_leak')
        result[row['id']]=dict(**row,wording=t)
    check(len(result)==len(set(t['repo'].split('/')[0].lower() for t in result.values()))==COUNT,'owner_count')
    return result

def variables(row,mapping):
    return sorted(mapping.values(),key=lambda v:rank('variable',row['id'],v))

def adapter(key,names,call):
    return (f"# kairos: {key}\ndef adapt(api, {', '.join(names)}):\n    return {call}\n").encode()

def make(row):
    t=P[row['parent']]
    labels=row['wording'];key=row['id']
    old=form_code(row['oldForm'],labels['prior'])
    target=form_code(row['newForm'],labels['roles'])
    addr='symbol:policy.py#'+row['symbol']
    a=dict(key=key,sourceId=addr,example=old)
    b=dict(id=key,key=key,repo=row['repo'],targetVersion=t['new']['version'],sourceId=addr,symbol=row['symbol'],
           request=labels['request'],variables=variables(row,labels['roles']),placeholder='...',
           intent='adapt' if row['category']=='transfer' else 'repeat')
    first=adapter(key,variables(row,labels['prior']),old)
    last=adapter(key,b['variables'],'...')
    check(all(e not in str(b) for e in (old,target)),'task_leak')
    return dict(key=key,host=a,brief=b,first=first,last=last,target=target)

def task_for(row,original=False):
    m=make(row); old=m['host']['example']
    return dict(symbol=row['symbol'],variables=variables(row,row['wording']['prior']) if original else m['brief']['variables'],
                oldCall=old if original else m['target'],newCall=old if original else m['target'])

def source(row,cache,era):
    c=P[row['parent']]
    with archive(c,cache,era) as z:
        names=inv.names(z)
        record=c[era]
        file=row[era+'Path']
        data=z.read(names[file])
        check(sha(data)==row[era+'Sha'] and sha(z.read(names[record['licensePath']]))==record['licenseSha256'],'changed_material')
    return data

def confirmation(row,cache):
    m=make(row)
    raw={era:source(row,cache,era) for era in ('old','new')}
    text={e:d.decode('utf-8-sig') for e,d in raw.items()}
    check(verify(task_for(row,True),text['old'],m['host']['example'])['passed'],'invalid_old_reference')
    check(verify(task_for(row),text['new'],m['target'])['passed'],'invalid_current_reference')
    for k,era,call,name in [('prior','old',m['host']['example'],'oldParams'),('roles','new',m['target'],'newParams')]:
        mapping=row['wording'][k]
        check(recheck.destinations(call,list(mapping.values()),row[name])==mapping,'wrong_binding')
    previous=row['wording']['prior']
    now=recheck.destinations(m['host']['example'],list(previous.values()),row['newParams'])
    check((now!=previous)==(row['category']=='migration'),'truth_drift')
    if row['category']=='migration' and row['roleChange']:
        check(now is None,'role_change_requires_unbindable')
    return raw,now

def build(cache,folder):
    rows=catalog()
    counts=collections.Counter()
    index=[]
    for key,r in rows.items():
        raw,now=confirmation(r,cache);entry=make(r)
        for era,stage,doc,meta in [('old','s1','first','host'),('new','s2','last','brief')]:
            put(folder/key/stage/'policy.py',raw[era])
            put(folder/key/stage/'adapter.py',entry[doc])
            put(folder/key/(stage+'.json'),entry[meta])
        why='not-bindable' if now is None else 'destinations-changed' if r['category']=='migration' else 'compatible'
        counts[why]+=1
        index.append(dict(key=key,category=r['category'],oldClaim=why,
               first=sha(entry['first']),last=sha(entry['last']),prior=sha(encode(entry['host'])),brief=sha(encode(entry['brief'])),
               old=sha(raw['old']),current=sha(raw['new'])))
    put(folder/'index.json',index)
    put(folder.parent/'dates.json',{key:dict(date=P[r['parent']]['old']['published'][:10],
                     version=P[r['parent']]['old']['version']) for key,r in rows.items()})
    print('verified',len(rows),counts,'assignment',hfile(folder/'index.json'))

def raw_check(row,era):
    c=P[row['parent']]
    src=c[era]
    info={}
    for name,actual,expected in [('source',row[era+'Path'],row[era+'Sha']),('notice',src['licensePath'],src['licenseSha256'])]:
        address='https://raw.githubusercontent.com/'+c['repo']+'/'+src['commit']+'/'+quote(actual)
        data=retrieve(address,655360)
        check(sha(data)==expected,'immutable_bytes_mismatch')
        info[name]=expected
    return dict(id=row['id'],era=era,commit=src['commit'],**info)

def fetch_confirm(home,records=None):
    from concurrent.futures import ThreadPoolExecutor
    if records is None:records=catalog().values()
    jobs=[(row,era) for row in records for era in ['old','new']]
    def confirm(args):
        row,era=args
        file=home/(row['id']+'-'+era+'.json')
        if file.exists():
            data=read(file)
            pin=P[row['parent']][era]
            check(data==dict(id=row['id'],era=era,commit=pin['commit'],source=row[era+'Sha'],
                             notice=pin['licenseSha256']),'bad_confirmation_cache')
            return data
        try:
            info=raw_check(*args)
            put(file,info)
            return info
        except Exception as exc:
            return dict(id=row['id'],era=era,error=str(exc) if isinstance(exc,Skip) else type(exc).__name__)
    with ThreadPoolExecutor(max_workers=4) as pool:
        items=list(pool.map(confirm,jobs))
    print('independent retrieval',collections.Counter(t.get('error','match') for t in items))
    if all('error' not in t for t in items):put(home/'manifest.json',items)
    else:
        print('failures',[(t['id'],t['era']) for t in items if 'error' in t][:12])
        raise SystemExit(1)

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('--cache',type=Path)
    p.add_argument('--out',type=Path,required=True)
    p.add_argument('--confirm-online',action='store_true')
    p.add_argument('--shortlist',type=Path)
    a=p.parse_args()
    check(not a.out.resolve().is_relative_to(HERE.parents[1]),'private_output_only')
    if a.shortlist:
        from roster import selected
        check(a.confirm_online and a.cache and hfile(a.shortlist)=='b39e6472370cf8c0e3ddfa9d51a267efe01d871b744691397387ac565f4f5101','shortlist')
        check(hfile(HERE/'acquisition.json')=='4ead60d9d4774267ada1efdadce4461d6af8edee2414a92d5cbb5f16205dec51','acquisition')
        candidates=selected(a.shortlist,read(HERE/'review.json'))['selected']
        for row in candidates:
            for era in ('old','new'):source(row,a.cache,era)
        fetch_confirm(a.out,candidates)
    elif a.confirm_online:fetch_confirm(a.out)
    else:build(a.cache,a.out)
