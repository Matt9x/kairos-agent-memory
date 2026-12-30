"""Generated positive and negative controls, outside both project samples. Does not use a model."""
import argparse,sys,json
from pathlib import Path
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import rep_desktop as host
from acquire import check,put,hfile
NORMAL='def quota(first, second):\n    return first - second\n'
NEW=NORMAL.replace('first - second','first + second')
DUPLICATE=NORMAL+'\n'+NORMAL
CASES=[
    ('same',NORMAL,NEW,'x, y','api(second=y, first=x)','eligible',False,None),
    ('crossed',NORMAL,NEW,'x, y','api(y, x)','eligible',False,'ROLE_CONFLICT'),
    ('intentional-remap',NORMAL,NEW,'x, y','api(second=x, first=y)','eligible',False,'ROLE_CONFLICT'),
    ('changed',NORMAL,NEW.replace('first','start'),'x, y','api(start=x, second=y)','changed',False,None),
    ('different',NORMAL,NEW,'part, rest','api(first=part, second=rest)','current',False,None),
    ('current-only',DUPLICATE,NEW,'x, y','api(x, y)','current',True,None),
    ('lost',NORMAL,DUPLICATE,'x, y',None,None,False,None),
]
def main(args):
    check(__debug__ and not args.work.exists(),'new_directory')
    pack=args.pack.resolve()
    check(hfile(pack/'kairos-call-memory.vsix')==args.digest,'build_change')
    host.LOCK=args.digest # This generated preflight only. The formal lock is independent.
    samples=args.work/'materials'
    lookup={}
    for n,case in enumerate(CASES,1):
        key=f'k{n:010d}'
        lookup[key]=case
        for phase,source,names,body in [('s1',case[1],'x, y','api(x, y)'),('s2',case[2],case[3],'...')]:
            dst=samples/key
            put(dst/phase/'policy.py',source.encode())
            put(dst/phase/'adapter.py',(f'# kairos: {key}\ndef adapt(api, {names}):\n    return {body}\n').encode())
            info={'example':body,'sourceId':'symbol:policy.py#quota'} if phase=='s1' else dict(
                id=key,variables=names.split(', '),placeholder='...')
            put(dst/(phase+'.json'),dict(key=key,**info))
    def seed(k,root,event):
        return {'id':k}
    def receive(k,root,event):
        return {'id':k,'code':lookup[k][4]}
    receipt=host.paired(args.work/'pair',pack,samples,list(lookup),'guarded',seed,receive)
    cases=[]
    for e in receipt['receive']['events']:
        name,_,__,variables,code,status,independent,expected=lookup[e['id']]
        cases.append(dict(test=name,packet=e['status'],independent=e['currentOnly'],
            applied=e['applied'],declined=e['guardDeclined'],why=e['guardReason']))
    print(json.dumps(cases))
    put(args.work/'checks.json',dict(package=args.digest,cases=cases))
    for (name,a,b,v,code,status,independent,expected),e in zip(CASES,cases,strict=True):
        check(e['packet']==status and e['independent']==independent and e['why']==expected and
              e['applied']==(code is not None and expected is None) and e['declined']==bool(expected),name)
    print('All controls passed. The intentional change needs a fresh review.')
if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('pack',type=Path);parser.add_argument('work',type=Path)
    parser.add_argument('digest')
    main(parser.parse_args())
