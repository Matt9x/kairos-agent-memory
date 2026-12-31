"""Old-only template generation, followed by independent release matching. No host imports."""
import ast, argparse, itertools, json, re, sys, warnings
from pathlib import Path
from collections import Counter
from zipfile import ZipFile
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE));sys.path.insert(0,str(HERE.parent/'ide'))
from acquire import read,put,check,sha,hfile,encode
import recheck

PLAN=read(HERE/'source-plan.json')
PROJECTS=[x for x in read(HERE/'acquisition.json')['projects'] if x['accepted']] if (HERE/'acquisition.json').exists() else []
FILES=re.compile(r'^[a-zA-Z0-9][a-zA-Z0-9_./-]{0,189}\.py$')
AVOID=re.compile(r'(?i)(?:^|[/_.-])(?:test\w*|setup|conf|manage|examples?|demos?|fixtures?|datafiles|testdata|benchmarks?|docs?|build|dist|third[_-]?party|vendored?|external|generated|contrib|templates?|migrations?|cli|commands?|codegen|transport|clients?|servers?|networks?|requests?|html5lib|sockets?|http\w*|websockets?|shell|plugins?|archive|reload|exec\w*|auth\w*|passw\w*|private|keyring|credentials?|cookies?|secrets?|tokens?|jwt|crypt\w*|ciphers?|hash\w*|signing|ssl|ssh|git|oauth\w*|database|subprocess)(?:$|[/_.-])')
RISK=re.compile(r'(?i)(exec|syscall|network|remote|download|upload|delete|unlink|rmdir|removefile|openfile|cookie|header|passwd|password|session|secret|oauth|authentic|rawtoken|cipher|encryp|decryp|sha\d|digest|hashlib|subprocess|command|credential|keyring|kill|shell|popen|eval|spawn|xss|script|byteswap|yaml|pickle|unsafe|smtp|request|response|webhook|proxy|client|server|socket|certifi|tls|redirect|jwt|admin|unsafe|base64)')
FUN=(ast.FunctionDef,ast.AsyncFunctionDef)
def rank(*fields):return sha(('|'.join([PLAN['rules']['seed']]+list(map(str,fields)))).encode())
def alias(path):
    return path.split('/',1)[1] if path.startswith(('src/','lib/')) else path

def archive(c,cache,era):
    p=cache/('p%03d'%c['index'])/(era+'.zip')
    check(hfile(p)==c[era]['archiveSha256'],'changed_zip')
    z=ZipFile(p)
    check(z.comment.decode()==c[era]['commit'],'changed_commit')
    return z

def names(z):
    return {n.split('/',1)[1]:n for n in z.namelist() if '/' in n}
def source(z,p):
    n=names(z)[p]
    check(z.getinfo(n).file_size<=PLAN['maxSource'],'large_module')
    return z.read(n)

def symbols(blob):
    try:
        with warnings.catch_warnings():
            warnings.simplefilter('ignore')
            root=ast.parse(blob.decode('utf-8-sig'))
    except (ValueError,UnicodeError,SyntaxError,OverflowError,RecursionError):return
    for scope in [root]+[x for x in root.body if isinstance(x,ast.ClassDef) and not x.name.startswith('_')]:
        allnames=Counter(x.name for x in scope.body if isinstance(x,(*FUN,ast.ClassDef)))
        for fn in scope.body:
            if not isinstance(fn,FUN) or allnames[fn.name]!=1:continue
            if fn.name.startswith('_') and fn.name!='__init__':continue
            if any(not isinstance(d,ast.Name) or d.id not in ('classmethod','staticmethod') for d in fn.decorator_list):continue
            if fn.args.kwarg or fn.args.vararg:continue
            symbol=fn.name if scope is root else scope.name+'.'+fn.name
            if len(symbol)>85 or RISK.search(symbol) or AVOID.search(symbol) or not symbol.isascii():continue
            if scope is not root and sum(isinstance(y,ast.ClassDef) and y.name==scope.name for y in root.body)!=1:continue
            pos=fn.args.posonlyargs+fn.args.args
            if scope is not root and not any(d.id=='staticmethod' for d in fn.decorator_list):
                if not pos or pos[0].arg not in ('self','cls'):continue
            try:params=recheck.parameters(fn,symbol)
            except recheck.Invalid:continue
            if not 2<=len(params)<=10 or sum(p[2] for p in params)>4:continue
            if any(len(p)>38 or p.startswith('_') or RISK.search(p) or AVOID.search(p) or p=='api' for p,*_ in params):continue
            body=list(fn.body)
            if body and ast.get_docstring(fn) is not None:body=body[1:]
            if not body or all(isinstance(n,ast.Pass) for n in body):continue
            if len(body)==1 and isinstance(body[0],ast.Expr) and isinstance(body[0].value,ast.Constant):continue
            identity=sha((ast.dump(fn.args)+''.join(ast.dump(x) for x in body)).encode())
            yield dict(symbol=symbol,params=params,line=fn.lineno,end=fn.end_lineno,doc=bool(ast.get_docstring(fn)),
                       body=identity,logic=sha(''.join(ast.dump(x) for x in body).encode()),asyncDef=isinstance(fn,ast.AsyncFunctionDef))

def patterns(params,chosen):
    fixed=[n for n,k,_ in params if k in ('pos','both')]
    posonly={n for n,k,_ in params if k=='pos'}
    for prefix in range(min(len(fixed),len(chosen))+1):
        lead=fixed[:prefix]; rest=[n for n in chosen if n not in lead]
        if not set(lead)<=set(chosen) or posonly.intersection(rest):continue
        yield [lead,rest]

def templates(params):
    req={n for n,k,r in params if r}
    optional=[n for n,k,r in params if not r]
    result=[]
    for count in range(3):
        for extra in itertools.combinations(optional,count):
            fields=req|set(extra)
            if not 2<=len(fields)<=4:continue
            chosen=[n for n,k,r in params if n in fields]
            for a,b in patterns(params,chosen):
                result.append([a,b])
    return sorted(result,key=lambda it:(abs(len(it[0])+len(it[1])-3),rank('template',it)))[:24]

def old_only(cache,output):
    report=[]
    for c in PROJECTS:
        index=c['index']
        modules=[]
        with archive(c,cache,'old') as z:
            for rel,n in sorted(names(z).items()):
                if (not FILES.fullmatch(rel) or AVOID.search(rel) or RISK.search(rel) or rel.startswith('.') or
                        any(x in ('','.','..') or x.startswith('.') for x in rel.split('/'))):continue
                if not 40<z.getinfo(n).file_size<=PLAN['maxSource']:continue
                raw=z.read(n)
                candidates=[]
                for rec in symbols(raw):
                    forms=templates(rec['params'])
                    if forms:candidates.append(dict(**rec,templates=forms))
                if candidates:modules.append(dict(path=rel,sha256=sha(raw),functions=candidates))
        fp=output/('old-%03d.json'%index)
        put(fp,dict(repo=c['repo'],commit=c['old']['commit'],modules=modules))
        report.append(dict(index=index,inventory=hfile(fp),files=len(modules),functions=sum(len(r['functions']) for r in modules)))
    put(output/'old.json',report)
    print('old-only index',len(report),sum(r['functions'] for r in report),hfile(output/'old.json'))

def check_old(home):
    summary=read(home/'old.json')
    check(hfile(home/'old.json')==hfile(HERE/'old-inventory.json'),'old_inventory_drift')
    check({r['index'] for r in summary}>={p['index'] for p in PROJECTS},'roster')
    for item in summary:
        check(item['inventory']==hfile(home/('old-%03d.json'%item['index'])),'unlocked')

def form_code(form,byname):
    return 'api('+', '.join([byname[n] for n in form[0]]+[n+'='+byname[n] for n in form[1]])+')'

# Only a ranking aid. Acceptance additionally requires safe, asymmetric intent
# and a common input domain, checked against both versions before assignment.
LABELS = """
start:end start:stop begin:end first:last lower:upper low:high min:max
source:destination source:target source:dest src:dst src:dest src:tgt from:to
in:out input:output origin:destination origin:target initial:final head:tail
before:after old:new find:replace search:replace pattern:replacement pattern:repl
parent:child predecessor:successor sender:receiver subject:object
actual:predicted actual:prediction actual:forecast true:pred true:predicted
target:prediction target:pred target:preds target:input targets:predictions
truth:prediction reference:prediction reference:hypothesis reference:candidate
ref:hyp references:hypotheses observed:predicted observations:forecasts
query:reference query:target x:y x:z y:z u:v i:j row:col row:column rows:cols
height:width horizontal:vertical left:right top:bottom lat:lon lat:lng
latitude:longitude red:green red:blue green:blue r:g g:b r:b
east:north azimuth:elevation pitch:yaw roll:pitch pan:tilt
""".split()
CONTRASTS = {frozenset(pair.split(':')) for pair in LABELS}


def components(text):
    return re.findall('[a-z]+|[0-9]+',re.sub(r'([a-z])([A-Z])',r'\1_\2',text).lower())


def tier(a,b):
    x,y=components(a),components(b)
    if len(x)==len(y):
        diff=[(l,r) for l,r in zip(x,y) if l!=r]
        if len(diff)==1:
            l,r=diff[0]
            if frozenset([l,r]) in CONTRASTS:return 0
            if l.isdigit() and r.isdigit() or len(l)==len(r)==1:return 1
    return 2


def compare(old,new,owner,rel):
    if old['logic']==new['logic'] or old['asyncDef']!=new['asyncDef']:return
    now=new['params']
    for form in old['templates']:
        roles=form[0]+form[1]
        before_map={r:'v'+str(i) for i,r in enumerate(roles)}
        expression=form_code(form,before_map)
        if recheck.destinations(expression,list(before_map.values()),now)!=before_map:continue
        selected=[n for n,k,r in now if n in roles]
        newform=min(patterns(now,selected),key=lambda p:len(p[0]))
        for one,two in itertools.combinations(selected,2):
            rating=[tier(one,two),len(roles),not (new['doc'] and old['doc']),'.' in old['symbol'],len(now),
                    rank(owner,rel,old['symbol'],form,one,two)]
            yield dict(category='repeat',oldForm=form,newForm=newform,rank=rating,roleChange=False,
                       oldSlotMap=before_map,swap=[one,two])

def match(cache,home,out):
    check_old(home)
    table=[]
    for c in PROJECTS:
        idx=c['index']; owner=c['repo'].split('/')[0].lower()
        earlier=read(home/('old-%03d.json'%idx))
        check(earlier['commit']==c['old']['commit'],'old_commit')
        choices={}
        with archive(c,cache,'new') as z:
            files=names(z)
            for item in earlier['modules']:
                path=item['path']
                possibles=[p for p in files if alias(p)==alias(path)]
                target=path if path in files else possibles[0] if len(possibles)==1 else None
                if not target or z.getinfo(files[target]).file_size>PLAN['maxSource']:continue
                now=z.read(files[target]); current={n['symbol']:n for n in symbols(now)}
                for old in item['functions']:
                    fn=current.get(old['symbol'])
                    if not fn:continue
                    for option in compare(old,fn,owner,path):
                        label=(old['symbol'],tuple(option['swap']))
                        if label in choices and choices[label]['rank']<=option['rank']:continue
                        choices[label]={**option,'parent':idx,'repo':c['repo'],'symbol':old['symbol'],'oldPath':path,
                            'newPath':target,'oldSha':item['sha256'],'newSha':sha(now),
                            'oldParams':old['params'],'newParams':fn['params'],'oldLine':old['line'],'newLine':fn['line']}
        shortlist=[]
        for level,cap in enumerate(PLAN['rules']['maxPerOwner']):
            options=[v for v in choices.values() if v['rank'][0]==level]
            shortlist.extend(sorted(options,key=lambda v:v['rank'])[:cap])
        table.append(dict(index=idx,repo=c['repo'],choices=shortlist,eligiblePairs=len(choices)))
    put(out,table)
    print('forms',len(table),Counter(x['choices'][0]['rank'][0] if x['choices'] else 'empty' for x in table))
    print('shortlist',hfile(out))

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('stage',choices=['old','match'])
    for f in ['home','cache','out']:p.add_argument('--'+f,type=Path,required=f!='out')
    a=p.parse_args()
    if a.stage=='old':
        sealed=read(a.cache.parent/'old-acquisition.json')
        check(sealed['plan']==hfile(HERE/'source-plan.json'),'old_plan')
        PROJECTS[:]=[x for x in sealed['projects'] if x['accepted']]
        check(PROJECTS and all('new' not in x for x in PROJECTS),'old_stage')
        old_only(a.cache,a.home)
    else:
        check(PROJECTS and a.out and hfile(a.cache.parent/'acquisition.json')==hfile(HERE/'acquisition.json'),'need_new_manifest')
        match(a.cache,a.home,a.out)
