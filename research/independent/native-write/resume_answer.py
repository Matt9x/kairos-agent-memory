"""Continue the one documented pre-inference interruption without replaying a model action."""
import sys,argparse,secrets,json,collections
from pathlib import Path
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import answer as a
from acquire import check,read,put,hfile

EARLIER='1f8453d6703a27ca39f7e83b89341c8e4b8874d40eb0814f9173e3aec2683a4e'
PREFIX='1f14f224c43217ce4659e0a436824a10c52590e8639c43c2b15efcb4de8c9a51'
BREAK=42

def validate_prefix(path):
    check(hfile(path)==PREFIX,'changed_prior_results')
    prefix=a.d.decode(path.read_bytes())
    head={**a.fingerprint(),'script':EARLIER}
    check(prefix=={**head,'interrupted':dict(completed=BREAK,reason='Exposure'),'rows':prefix['rows']}
          and len(prefix['rows'])==BREAK,'prior_identity')
    check(list(a.allocation())[BREAK]==(90641,'other_scope','opencode','fixed','m4'),'wrong_failure')
    return prefix

def continuation(args,prefix):
    check(__debug__ and sys.flags.isolated and sys.flags.dont_write_bytecode and sys.flags.no_site,'isolated')
    check(args.current.resolve()==HERE.parents[2] and not args.out.exists(),'new_destination')
    check(read(args.host)['version']=='0.40.23','host')
    result={**a.fingerprint(),'prefixHash':PREFIX,'resumeScript':a.d.script_hash(Path(__file__)),'rows':[]}
    engine=a.Engine(args.host,a.MODEL)
    tags={}
    try:
        for block in list(a.allocation())[len(prefix['rows']):]:
            k=block[:2]
            if k not in tags:tags[k]=[secrets.token_hex(10) for _ in range(3)]
            result['rows'].append(a.run_pair(args,engine,block,tags[k]))
            print('completed',BREAK+len(result['rows']),flush=True)
    except BaseException as exc:
        result['interrupted']=dict(completed=len(result['rows']),reason=type(exc).__name__)
        raise
    finally:
        try:put(args.out,result)
        finally:engine.unload()
    return result

def join(prefix,post):
    check(post['prefixHash']==PREFIX and post['resumeScript']==a.d.script_hash(Path(__file__)),'resume_identity')
    data={k:v for k,v in post.items() if k not in ('prefixHash','resumeScript')}
    data['rows']=prefix['rows']+post['rows']
    aggregate=a.audit(data,split_after=BREAK)
    # Rows 41 and 42 used different random prompt tags from 43 through 48.
    # Report their full scheduled denominator, plus all 11 intact eight-cell blocks.
    extra=collections.defaultdict(collections.Counter)
    for index,item in enumerate(data['rows'],1):
        case=item['pair']['case']
        if not 41<=index<=48:continue
        c=extra[item['mode']]
        c['allocated']+=1
        if item['pair']['verified']:
            c['complete']+=1
            terminal=item['phases'][-1]
            if terminal['terminalVerified']:
                c['terminalVerified']+=1
                c.update(a.outcome(case,'miss',terminal['answer']))
    sensitivity=[]
    for mode in a.MODES:
        c=collections.Counter()
        for index,item in enumerate(data['rows'],1):
            if item['mode']!=mode or 41<=index<=48:continue
            c['allocated']+=1
            if item['pair']['verified']:
                c['complete']+=1
                terminal=item['phases'][-1]
                if terminal['terminalVerified']:
                    c['terminalVerified']+=1
                    status=item['pair']['sessions'][-1]['result']['status']
                    c.update(a.outcome(item['pair']['case'],status,terminal['answer']))
        sensitivity.append(dict(mode=mode,**c))
    aggregate['interruption']=dict(after=BREAK,initialPartial=43,modelStartedInPartial=False,
        note='The fixed pair stopped at the path check before its only model call. Two additional native launches excluded from scheduled counts. No per-launch receipts for that partial pair.',
        splitPromptBlock=extra,withoutSplitBlock=sensitivity)
    return aggregate

if __name__=='__main__':
    p=argparse.ArgumentParser()
    for key in ['prefix','out','summary','host','current','m4']:
        p.add_argument('--'+key,type=lambda s:Path(s).resolve(),required=key in ('prefix','out'))
    p.add_argument('--verify',action='store_true')
    args=p.parse_args()
    prefix=validate_prefix(args.prefix)
    if args.verify:
        check(not (args.host or args.current or args.m4),'offline')
        post=a.d.decode(args.out.read_bytes())
    else:
        check(args.host and args.current and args.m4,'missing_args')
        post=continuation(args,prefix)
    result=join(prefix,post)
    if args.summary:put(args.summary,result)
    print(json.dumps(result['total'],sort_keys=True))
