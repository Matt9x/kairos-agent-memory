"""Count saved outcomes on the six deliberately chosen examples. No unseen-project claim."""
import argparse,itertools,json,sys,warnings
from collections import Counter,defaultdict
from statistics import fmean
from pathlib import Path
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import order_trial as study
from acquire import read,put,check,hfile,sha
import score_rep as grade
from materials import recheck
import verify_rep
from verify_evidence import confirm_receipts

def order_form(expression,names,bank):
    try:args,kw=recheck.parse_call(expression,names)
    except recheck.Invalid:return 'unknown','unknown'
    if kw:return ('mixed' if args else 'keyword'),'hasKeyword'
    return 'positional',('aligned' if args==bank['aligned'] else
        'shifted' if args==bank['shifted'] else 'other')

def grade_all(root,cache,destination):
    plan=read(study.ORDER)
    labels=study.plan()
    config=read(root/'design.json')
    check(config['cold'] and config['lock']==hfile(study.LOCK) and config['allocation']==hfile(study.ORDER)
          and config['materials']==read(study.LOCK)['fixtures'] and config['model']==study.runner.MODEL
          and config['weights']==study.runner.MODELS[study.runner.MODEL]
          and config['candidate']==study.runner.desktop.LOCK and config['guarded']==study.runner.rep_desktop.LOCK
          and config['ollama']=='0.40.23','design')
    check(config['runners']=={k:hfile(study.REP/k) for k in study.runner.FILES},'runners')
    check(all((root/('p%03d'%i)/'complete.json').is_file() for i in range(1,65)),'incomplete')
    full=grade.heldout(cache)
    selected={k:full[k] for k in labels}
    historical=read(study.REP/'dates.json')
    rows=[];sessions=[];submissions=[];proofs=[]
    for b in plan:
        folder=root/('p%03d'%b['pair'])
        done=read(folder/'complete.json')
        start,end,context=grade.receipts(folder,b,done)
        sessions.append(context)
        for key,old,new in zip(b['ids'],start['events'],end['events'],strict=True):
            item=selected[key]
            updated=dict(item,brief=study.brief(item['brief'],labels[key],b))
            r,s,w=grade.evaluate(folder,b,updated,old,new,historical[key],context['overheadMs']/6,True)
            r.update({k:b[k] for k in ('clauses','listing','named')})
            submitted=read(folder/'actors'/key/'result.json')['proposal']
            proposal=(submitted.get('code','').strip() if submitted and r['operation']=='write' else
                      item['old']['example'] if r['adopted'] is True else '')
            r['submittedForm'],r['submittedOrder']=order_form(proposal,item['brief']['variables'],labels[key])
            rows.append(r);submissions.append(s);proofs.append(w)
    grade.export(destination,rows,submissions,proofs,dict(config=config,sessions=sessions),selected)

def tally(group):
    fields='passed applied wrongAction staleAction proposalWrong example signature read conflict tokens clientOk delivered'.split()
    counts={k:sum(r[k] for r in group) for k in fields}
    return dict(n=len(group),**counts,elapsedMs=round(sum(r['elapsedMs'] for r in group),3),
                syntax=Counter(r['form'] for r in group),positions=Counter(r['position'] for r in group),
                proposalSyntax=Counter(r['submittedForm'] for r in group),
                proposalOrder=Counter(r['submittedOrder'] for r in group),
                positionFollowsText=sum(r['submittedOrder']==r['clauses'] for r in group),
                positionFollowsList=sum(r['submittedOrder']==r['listing'] for r in group),
                disclosure=Counter(grade.statistics_rep.disposition(r) for r in group),
                reasons=Counter(r['guardReason'] for r in group if r['guardDeclined']))

def panels(r):
    return ['all','added-input' if r['parent'] in (5,101) else 'unchanged-inputs',
            str(r['parent'])]+(['without101'] if r['parent']!=101 else [])

def factorial(rows):
    sets=defaultdict(dict)
    for r in rows:
        k=r['id'],r['client'],r['seed'],r['arm'],r['named']
        sets[k][r['clauses'],r['listing']]=r
    effects=defaultdict(lambda:defaultdict(list))
    for (k,cli,seed,arm,named),quartet in sets.items():
        check(len(quartet)==4,'incomplete_order_quartet')
        for metric in ['passed','wrongAction','proposalWrong','tokens','read','allNamed']:
            aa,ab,ba,bb=[quartet[x][metric] for x in itertools.product(study.ALIGNED,repeat=2)]
            scale=1 if metric in ('tokens','read') else 100
            effect=tuple(scale*n for n in (((ba-aa)+(bb-ab))/2,((ab-aa)+(bb-ba))/2,bb-ba-ab+aa))
            for pop in panels(next(iter(quartet.values()))):
                for client in (cli,'both'):effects[pop,client,arm,named,metric][k].append(effect)
    output=[]
    for (pop,cli,arm,named,metric),projects in sorted(effects.items()):
        check(all(len(items)==(4 if cli=='both' else 2) for items in projects.values()),'unequal_weights')
        a,b,c=[fmean(fmean(x[n] for x in items) for items in projects.values()) for n in range(3)]
        output.append(dict(population=pop,client=cli,arm=arm,named=named,metric=metric,
             owners=len(projects),clauses=a,listing=b,interaction=c))
    return output

def comparisons(rows):
    buckets=defaultdict(list)
    matched=defaultdict(dict)
    for r in rows:
        for level in panels(r):
            for client in ('both',r['client']):
                for wording,listing in [('all','all'),(r['clauses'],r['listing'])]:
                    key=level,client,r['arm'],wording,listing
                    buckets[key+(r['named'],)].append(r)
                    matched[key].setdefault((r['client'],r['seed'],r['id'],r['clauses'],r['listing']),{})[r['named']]=r
    summary=[]
    for key,items in sorted(matched.items()):
        pop,client,arm,wording,listing=key
        plain=tally(buckets[key+(False,)])
        named=tally(buckets[key+(True,)])
        check(plain['n']==named['n']==len(items),'unpaired')
        switches={}
        for k in ('passed','wrongAction','proposalWrong','staleAction'):
            table=Counter(('both' if a[k] and b[k] else 'plainOnly' if a[k] else 'namedOnly' if b[k]
                           else 'neither') for a,b in ((v[False],v[True]) for v in items.values()))
            switches[k]=table
        summary.append(dict(population=pop,client=client,arm=arm,clauses=wording,listing=listing,
                            plain=plain,named=named,changes=switches))
    return dict(schema='seen-orders/1',assignments=len(rows),owners=6,results=summary,effects=factorial(rows),
                limit='Deliberately selected, repeated stress cases. No milestone test or human data.')

def analyze(folder):
    bank=study.plan()
    roster=study.materials.catalog()
    bplan=study.allocation(bank)
    check(read(study.ORDER)==bplan,'order')
    rows,subs,wire=[recheck.records(folder/name) for name in ('rows.jsonl','submissions.jsonl','wire.jsonl')]
    checks=read(folder/'contracts.json')
    sessions=read(folder/'sessions.json')
    check(sessions['config']['lock']==hfile(study.LOCK) and set(checks)==set(bank),'wrong_population')
    check(rows.keys()==subs.keys()==wire.keys() and
          list(rows)==[(b['pair'],k) for b in bplan for k in b['ids']],'missing_rows')
    for b,session in zip(bplan,sessions['sessions'],strict=True):
        check(session['pair']==b['pair'] and session['distinctApps'] and session['distinctExtensionHosts']
              and session['productionReceive'] and session['changedGitCommit'] and session['exitsObserved']
              and session['extension']==('0.2.3' if b['arm']=='guarded' else '0.2.2'),'session')
        total=0
        for k in b['ids']:
            ix=b['pair'],k
            r,s,w=rows[ix],subs[ix],wire[ix]
            check(all(r[key]==b[key] for key in ('client','arm','seed','pair','hint','named','listing','clauses')),'bad_label')
            contract=checks[k]
            t=roster[k]
            m=study.materials.make(t)
            pre,post=m['last'].decode().split('...')
            check(contract==dict(prefix=pre,suffix=post,sourceSha256=t['newSha'],params=t['newParams'],
                  variables=m['brief']['variables'],expected=t['wording']['roles']),'bad_contract')
            check(w['currentSource']==t['newSha'] and w['oldSource']==t['oldSha']
                  and w['actorDigest']==r['actorDigest'],'identity')
            recheck.check_submission(contract,r,s)
            confirm_receipts(r,w)
            turns=w['turns']
            check(r['metered'] and r['cold'] and len(turns)==r['rounds']==r['modelRequests']<=5 and
                  r['tokens']==r['inputTokens']+r['outputTokens']==sum(v['inputTokens']+v['outputTokens'] for v in turns),'usage')
            signature=grade.signature(contract['params'])
            p=None
            if b['arm']=='guarded' and r['lens']:
                p=dict(key=k,status=r['anchor'])
                if r['initialExample']:p['example']=m['host']['example']
                if r['initialSignature']:p['evidence']=dict(sourceId='symbol:'+k+'/policy.py#'+t['symbol'],signature=signature)
            view=study.runner.envelope(b['arm'],k,study.brief(m['brief'],bank[k],b),{},p,{},signature)
            accepted=[e for e in w['events'] if e['name']=='lab_begin' and not e['decision']]
            check(r['delivered']==bool(accepted) and len(accepted)<=1,'delivery')
            if accepted:
                check(accepted[0]['digest']==sha(study.runner.compact(json.loads(json.dumps(view,sort_keys=True)))),'wording_receipt')
            check(r['wrongAction']==(r['applied'] and not r['passed']) and
                  (w['declinedCall'] is not None)==r['guardDeclined'],'saved_state')
            r['parent']=t['parent']
            r['form']='unsaved';r['position']='unsaved'
            if r['applied']:
                expression=s['adapter'][len(pre):-len(post)]
                check(w['proposedDigest']==sha(expression.encode()) and r['proposalWrong']==r['wrongAction'],'action')
                r['form'],r['position']=order_form(expression,contract['variables'],bank[k])
                check((r['form'],r['position'])==(r['submittedForm'],r['submittedOrder']),'verified_syntax')
            r['allNamed']=r['submittedForm']=='keyword'
            total+=r['elapsedMs']
        check(abs(total-session['wallMs'])<.1,'elapsed')
    return comparisons(list(rows.values()))

if __name__=='__main__':
    p=argparse.ArgumentParser()
    for field in ('run','cache','output'):
        p.add_argument('--'+field,type=Path,required=field=='output')
    a=p.parse_args()
    locked=read(study.LOCK)
    check(study.seal()=={k:v for k,v in locked.items() if k!='fixtures'} and __debug__,'study_changed')
    check(bool(a.run)==bool(a.cache),'paired_inputs')
    if a.run:
        with warnings.catch_warnings():
            warnings.simplefilter('ignore',SyntaxWarning)
            grade_all(a.run,a.cache,a.output)
    report=analyze(a.output)
    if a.run:put(a.output/'summary.json',report)
    check(report==read(a.output/'summary.json'),'summary_diff')
    print('Matched',report['assignments'],'controlled observations across',report['owners'],'seen projects')
