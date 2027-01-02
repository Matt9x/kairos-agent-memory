"""Directional tasks. Only the English request changes in the two receiving briefs."""
from __future__ import annotations
import argparse
from concurrent.futures import ThreadPoolExecutor
from collections import Counter
import keyword
from pathlib import Path
import re
import sys
import warnings
from urllib.parse import quote

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE),str(HERE.parent/'utility')]
import acquire
import inventory
import recheck
from acquire import read, check, hfile, put, sha, encode, retrieve, Skip
from utility_oracle import verify

check(acquire.HERE == inventory.HERE == HERE, 'mixed_trial_modules')
PROJECTS = inventory.PROJECTS
P = {p['index']:p for p in PROJECTS}
ROSTER = '7bea7ea4036ec162aaf68f36752711d6d56fd04a54646ab5442026d4bacadb18'
WORDING = '65cd6af901e7c12af1cb9daaf220fa4f33c167596c0e649db8d98343527f527a'
SWITCHED = '3ba530e68deb3752e31a48c27af7b994a6bad00546d38544da18cefba0beec11'
ACQUISITION = 'e62360765bd5dd6b787d55b387618c33b9845ee2b8470be306f2754a89516805'
COUNT = 16


def request_names(row, mapping, text):
    check(type(text) is str and text.isascii() and text.isprintable() and len(text)<=550,
          'invalid_question')
    words=re.findall(r'[a-zA-Z_]\w*',text)
    parameters={p[0].casefold() for field in ('oldParams','newParams') for p in row[field]}
    check(not parameters.intersection(w.casefold() for w in words),'parameter_leak')
    check(not re.search(r'api\s*\(|[{}]|\b(?:keep|swap|switched|prior|previous|eligible|baseline|guarded)\b',text,re.I),'label_leak')
    mentions=[w for w in words if w in set(mapping.values())]
    check(sorted(mentions)==sorted(mapping.values()),'name_occurrences')
    return mentions


def check_labels(row, before, changed):
    check(set(before)=={'parent','prior','roles','request'} and before['parent']==row['parent'],
          'primary_labels')
    check(set(changed)=={'roles','request'},'alternative_labels')
    names=before['prior']
    check(before['roles']==names and 2<=len(names)<=4,'old_agreement')
    for form in (row['oldForm'],row['newForm']):
        check(set(form[0]+form[1])==set(names) and len(form[0]+form[1])==len(names),'input_count')
    check(len(set(names.values()))==len(names) and all(
        s.isascii() and s.isidentifier() and not keyword.iskeyword(s) and s not in ('api','self','cls','__debug__')
        for s in names.values()),'variable_set')
    a,b=row['swap']
    check(a!=b and a in names and b in names,'swap_role')
    expected={**names,a:names[b],b:names[a]}
    check(changed['roles']==expected and changed['request']!=before['request'],'wrong_exchange')
    check(request_names(row,names,before['request'])==request_names(row,expected,changed['request']),'mention_order')
    check(row['category']=='repeat' and not row['roleChange'],'old_contract')


def catalog(goal='keep'):
    check(goal in ('keep','swap'),'unknown_intent')
    for file,expected in [('acquisition',ACQUISITION),('roster',ROSTER),('wording',WORDING),('switched',SWITCHED)]:
        check(hfile(HERE/(file+'.json'))==expected,'changed_'+file)
    before=read(HERE/'wording.json')
    switched=read(HERE/'switched.json')
    rows=read(HERE/'roster.json')['selected']
    check(len(switched)==len(rows)==COUNT and {r['id'] for r in rows}==set(switched),'subjects')
    result={}
    for row,label in zip(rows,before,strict=True):
        k=row['id']
        other=switched[k]
        check(row['repo']==P[row['parent']]['repo'],'owner')
        check_labels(row,label,other)
        result[k]={**row,'wording':label if goal=='keep' else {**label,**other}}
    check(len({r['repo'].split('/')[0].casefold() for r in rows})==COUNT,'distinct_owners')
    return result


def variables(row,mapping):
    return sorted(mapping.values(), key=lambda v: inventory.rank('variable',row['id'],v))


def adapter(key,labels,call):
    return (f"# kairos: {key}\ndef adapt(api, {', '.join(labels)}):\n    return {call}\n").encode()


def make(row):
    labels,k=row['wording'],row['id']
    old=inventory.form_code(row['oldForm'],labels['prior'])
    target=inventory.form_code(row['newForm'],labels['roles'])
    addr='symbol:policy.py#'+row['symbol']
    names=variables(row,labels['roles'])
    check(names==variables(row,labels['prior']),'variable_order')
    host=dict(key=k,sourceId=addr,example=old)
    # The inherited field describes an interface-compatible call. Never use
    # it as the user-supplied goal or infer the goal from the variable order.
    brief=dict(id=k,key=k,repo=row['repo'],targetVersion=P[row['parent']]['new']['version'],
               sourceId=addr,symbol=row['symbol'],request=labels['request'],variables=names,
               placeholder='...',intent='repeat')
    check(all(x not in str(brief) for x in (old,target)),'task_leak')
    return dict(key=k,host=host,brief=brief,first=adapter(k,names,old),last=adapter(k,names,'...'),target=target)


def task_for(row,original=False):
    m=make(row)
    call=m['host']['example'] if original else m['target']
    return dict(symbol=row['symbol'],variables=m['brief']['variables'],oldCall=call,newCall=call)


def source(row,cache,era):
    check(era in ('old','new'),'bad_era')
    c=P[row['parent']]
    with inventory.archive(c,cache,era) as archive:
        names=inventory.names(archive)
        data=inventory.source(archive,row[era+'Path'])
        check(sha(data)==row[era+'Sha'] and
              sha(archive.read(names[c[era]['licensePath']]))==c[era]['licenseSha256'],'source_mismatch')
        return data


def confirmation(row,cache):
    raw={era:source(row,cache,era) for era in ('old','new')}
    old,now=[raw[era].decode('utf-8-sig') for era in ('old','new')]
    m=make(row)
    initial=m['host']['example']
    current=m['target']
    names=m['brief']['variables']
    roles=row['wording']['roles']
    origin=row['wording']['prior']
    check(verify(task_for(row,True),old,initial,era='old')['passed'],'old_reference')
    check(verify(task_for(row),now,current)['passed'],'current_reference')
    check(recheck.destinations(initial,names,row['oldParams'])==origin,'old_names')
    bound=recheck.destinations(initial,names,row['newParams'])
    check(bound==origin and recheck.destinations(current,names,row['newParams'])==roles,'binding_drift')
    check(verify(task_for(row),now,initial)['passed']==(origin==roles),'history_mismatch')
    return raw,bound


def validate_pair(keep,swap,cache):
    original=make(keep)
    changed=make(swap)
    check(original['first']==changed['first'] and original['last']==changed['last'] and
          original['host']==changed['host'],'different_consumers')
    check({**original['brief'],'request':changed['brief']['request']}==changed['brief'],'different_context')
    raw,_=confirmation(keep,cache)
    other,_=confirmation(swap,cache)
    check(raw==other,'changed_source')
    for row,answer in ((keep,changed['target']),(swap,original['target'])):
        check(not verify(task_for(row),raw['new'].decode('utf-8-sig'),answer)['passed'],'role_insensitive')
    return raw


def build(cache,folder):
    keep,swap=catalog(),catalog('swap')
    index=[]
    for k,row in keep.items():
        raw=validate_pair(row,swap[k],cache)
        entry=make(row)
        for era,stage,doc,meta in [('old','s1','first','host'),('new','s2','last','brief')]:
            put(folder/k/stage/'policy.py',raw[era])
            put(folder/k/stage/'adapter.py',entry[doc])
            put(folder/k/(stage+'.json'),entry[meta])
        index.append(dict(key=k,category='repeat',oldClaim='compatible',first=sha(entry['first']),
                  last=sha(entry['last']),prior=sha(encode(entry['host'])),brief=sha(encode(entry['brief'])),
                  old=sha(raw['old']),current=sha(raw['new'])))
    put(folder/'index.json',index)
    put(folder.parent/'dates.json',{k:dict(date=P[t['parent']]['old']['published'][:10],
                version=P[t['parent']]['old']['version']) for k,t in keep.items()})
    print('fixed input pairs',len(index),'original and switched directions checked',hfile(folder/'index.json'))


def proof(row,era):
    pin=P[row['parent']][era]
    return dict(id=row['id'],era=era,commit=pin['commit'],source=row[era+'Sha'],notice=pin['licenseSha256'])


def fetch_confirm(home):
    keep=catalog()
    jobs=[(row,era) for row in keep.values() for era in ('old','new')]
    def confirm(job):
        row,era=job
        expected=proof(row,era)
        path=home/(row['id']+'-'+era+'.json')
        if path.exists():
            check(read(path)==expected,'changed_proof')
            return expected
        pin=P[row['parent']][era]
        prefix='https://raw.githubusercontent.com/'+pin['repo']+'/'+pin['commit']+'/'
        for file,key in ((row[era+'Path'],'source'),(pin['licensePath'],'notice')):
            data=retrieve(prefix+quote(file),655360)
            check(sha(data)==expected[key],'pinned_blob_drift')
        put(path,expected)
        return expected
    with ThreadPoolExecutor(max_workers=4) as pool:
        result=list(pool.map(confirm,jobs))
    put(home/'manifest.json',result)
    print('verified immutable modules and root notices',len(result),hfile(home/'manifest.json'))


if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('--cache',type=Path)
    p.add_argument('--out',type=Path,required=True)
    p.add_argument('--confirm-online',action='store_true')
    args=p.parse_args()
    check(__debug__ and sys.flags.isolated and sys.flags.no_site and sys.flags.dont_write_bytecode,'use_isolated_python')
    check(not args.out.resolve().is_relative_to(HERE.parents[1]),'private_folder')
    with warnings.catch_warnings():
        warnings.simplefilter('ignore',SyntaxWarning)
        if args.confirm_online:
            fetch_confirm(args.out)
        else:
            check(args.cache is not None,'need_archives')
            build(args.cache,args.out)
