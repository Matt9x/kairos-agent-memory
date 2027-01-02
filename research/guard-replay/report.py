"""Join outcomes only after the production decisions and the full action roster are sealed."""
from collections import Counter
from pathlib import Path
import re
from actions import (ORDER, INDEX, PACKAGE, RUNNERS, SUBMITTED, digest, encode, parse, safe, put,
                     need, syntax, assign, scripts)
SCORES={'rows.jsonl':'1488b00d19bebc41e3a8720f70b3364cf6ac63ed5a7610c263910f4d599b16f2',
        'wire.jsonl':'815e6dacb331ca275e56d7d702d23e615ee5efda530362d7460d310ab3f61072',
        'contracts.json':'daddc5d149951b6e1c6a02e85b49d0ef112651c31941199f9d8cee23bcf9fca1'}


def binding(parsed,params):
    pos,kw=parsed
    positions=[p for p,kind,_ in params if kind in ('pos','both')]
    named={p for p,kind,_ in params if kind in ('kw','both')}
    required={p for p,_,mandatory in params if mandatory}
    result=dict(zip(positions,pos))
    need(len(pos)==len(result) and not set(kw)&set(result) and set(kw)<=named,'binding impossible')
    result.update(kw)
    need(required<=set(result),'missing required argument')
    return result


def signature(params):
    pieces=[]; star=False
    for i,(name,kind,mandatory) in enumerate(params):
        need(kind in ('both','kw','pos'),'unsupported source')
        if kind=='kw' and not star:
            pieces.append('*')
            star=True
        pieces.append(name if mandatory else name+'=...')
        if kind=='pos' and (i+1==len(params) or params[i+1][1]!='pos'):
            pieces.append('/')
    return 'api('+', '.join(pieces)+')'


def relation(code,example,params,variables):
    current,old=syntax(code,variables),syntax(example,variables)
    if binding(current,params)!=binding(old,params):
        return 'different_mapping'
    if current!=old:
        return 'same_mapping_different_syntax'
    return 'same_text' if code==example else 'same_syntax_variant'


def validate_plan(plan):
    groups={}
    seen=set()
    calls={}
    for item in plan['slots']:
        k=item['id'];slot=(item['pair'],k)
        need(re.fullmatch('k[0-9a-f]{10}',k) and slot not in seen,'duplicate task allocation')
        seen.add(slot)
        if item['callDigest'] is not None:
            groups.setdefault(k,set()).add(item['fileDigest'])
            a=(k,item['fileDigest'])
            need(calls.setdefault(a,item['callDigest'])==item['callDigest'],'inconsistent code')
    need(assign(groups,plan['batchLimit'])==plan['batches'],'incorrect batch partition')
    return calls


def evidence(public):
    lock=parse(safe(public,'lock.json'))
    need(lock['schema']=='guarded-history/1' and lock['methods']==scripts() and lock['runners']==RUNNERS
         and (lock['order'],lock['submissions'],lock['index'],lock['package'])==(ORDER,SUBMITTED,INDEX,PACKAGE),
         'incorrect method or inputs')
    plan=parse(safe(public,'actions.json',lock['actions']))
    calls=validate_plan(plan)
    seal=parse(safe(public,'decisions.json'))
    need(seal['lock']==digest(encode(lock)) and len(seal['receipts'])==len(plan['batches']),'incomplete decision set')
    decisions={}
    for i,(panel,checksum) in enumerate(zip(plan['batches'],seal['receipts'],strict=True),1):
        receipt=parse(safe(public,f'b{i:03d}.json',checksum))
        need(receipt['batch']==i and receipt['extensionVersion']=='0.2.3' and receipt['productionReceive']
             and receipt['restartVerified'] and receipt['hostExits']==2 and receipt['sidecarExits'] in (1,2)
             and receipt['publications']==sum(x['lens'] for x in receipt['rows']),'session receipt')
        for item,row in zip(panel,receipt['rows'],strict=True):
            key=(item['id'],item['fileDigest'])
            need(key not in decisions and (row['id'],row['fileDigest'])==key and calls[key]==row['callDigest'],
                 'action replacement')
            need(row['context'] in ('current','changed','eligible','none') and
                 (row['context']=='none')==(row['reason']=='NO_EVIDENCE')==(not row['lens']) and
                 (row['context']=='eligible')==(row['priorDigest'] is not None) and
                 (row['context'] in ('current','changed'))==(row['signatureDigest'] is not None),'delivery mismatch')
            need(row['applied']==(row['reason'] is None) and
                 (row['savedDigest']==row['fileDigest'])==row['applied'],'decision mismatch')
            need(row['reason'] in (None,'NO_EVIDENCE','ROLE_CONFLICT','INVALID_CALL','UNBINDABLE_CALL'),
                 'unknown refusal')
            need(row['registration'] in ('stored','current_only','declined'),'unrecognized enrollment')
            if row['registration']=='current_only':
                need(row['context'] in ('current','none') and row['registrationReason'] in
                     ('AMBIGUOUS_SYMBOL','SYMBOL_NOT_FOUND','UNSUPPORTED_SYMBOL','EXAMPLE_NOT_BINDABLE'),
                     'no prior after independent consent')
            if row['registration']=='declined':
                need(row['context']=='none','implicit fallback')
            decisions[key]=row
    need(set(calls)==set(decisions),'unreplayed action')
    return plan,decisions


def tally(rows):
    saved=[r for r in rows if r['saved']]
    denied=[r for r in saved if not r['applied']]
    return {'n':len(rows),'projects':len({r['id'] for r in rows}),'originallySaved':len(saved),
            'withoutSavedAction':len(rows)-len(saved),
            'originalWrong':sum(r['wrong'] for r in rows),'originalPass':sum(r['passed'] for r in rows),
            'wouldBlockWrong':sum(r['wrong'] for r in denied),'wouldBlockCorrect':sum(r['passed'] for r in denied),
            'allowedWrong':sum(r['wrong'] and r['applied'] for r in saved),
            'allowedCorrect':sum(r['passed'] and r['applied'] for r in saved),
            'roleComparison':sum(r['context']=='eligible' for r in saved),
            'conflicts':sum(r['reason']=='ROLE_CONFLICT' for r in denied),
            'roleDisagreements':sum(r['context']=='eligible' and
                ((r['reason']=='ROLE_CONFLICT')!=(r['comparison']=='different_mapping')) for r in saved),
            'currentOnlyGrants':sum(r['grant'] for r in saved),
            'fallbackDelivered':sum(r['grant'] and r['context']=='current' for r in saved),
            'priorToSignature':sum(r['oldExample'] and r['context'] in ('current','changed') for r in saved),
            'noEvidence':sum(r['reason']=='NO_EVIDENCE' for r in denied)}


def strata(rows,fields):
    result={'total':tally(rows)}
    for field in fields:
        groups={}
        for row in rows:
            groups.setdefault(str(row[field]),[]).append(row)
        result[field]={key:tally(group) for key,group in groups.items()}
    return result


def compute(plan,decisions,labels):
    weighted=[]; unique={}
    for pos,truth in zip(plan['slots'],labels,strict=True):
        need((truth['pair'],truth['id'])==(pos['pair'],pos['id']),'grade order')
        saved=pos['callDigest'] is not None
        need(truth['passed']+truth['wrong']==int(saved),'grade denominator')
        record={**truth,'saved':saved,'client':pos['client'],'hint':pos['hint'],
                'applied':False,'reason':'not_replayed','context':'not_replayed','grant':False}
        if saved:
            k=(pos['id'],pos['fileDigest'])
            replay=decisions[k]
            record.update(applied=replay['applied'],reason=replay['reason'] or 'allowed',
                          context=replay['context'],grant=replay['registration']=='current_only')
            need((truth['comparison']!='not_visible')==(replay['context']=='eligible') and
                 (replay['reason']!='ROLE_CONFLICT' or replay['context']=='eligible'),'unavailable comparison')
            previous='both' if truth['oldExample'] and truth['oldSignature'] else 'example' if truth['oldExample'] else (
                'signature' if truth['oldSignature'] else 'absent')
            record['transition']=previous+' -> '+('authorized_current' if record['grant'] and
                record['context']=='current' else record['context'])
            fixed={k:v for k,v in record.items() if k not in ('pair','hint','client')}
            need(unique.setdefault(k,fixed)==fixed,'different grades for duplicate action')
        else:
            record['transition']='not_replayed'
        weighted.append(record)
    fields=['context','reason','comparison','category','transition']
    return {'interpretation':'post-hoc fixed expression replay; no new model outcomes',
            'sessions':len(plan['batches']),'originalPositions':strata(weighted,fields+['hint','client']),
            'distinctActions':strata(list(unique.values()),fields)}


def score(full,materials,pub,plan,codes):
    replayed,decisions=evidence(pub)
    need(plan==replayed,'unpaired roster')
    def index(file):
        rows=[parse(x) for x in safe(full,file,SCORES[file]).splitlines()]
        mapping={(row['pair'],row['id']):row for row in rows}
        need(len(mapping)==len(rows),'duplicate historical row')
        return mapping
    rows=index('rows.jsonl')
    wire=index('wire.jsonl')
    contracts=parse(safe(full,'contracts.json',SCORES['contracts.json']))
    need({k for k,x in rows.items() if x['arm']=='candidate'}=={(x['pair'],x['id']) for x in plan['slots']},
         'incomplete candidate positions')
    labels=[]
    for item in plan['slots']:
        k=item['id']; slot=(item['pair'],k)
        row=rows[slot]; proof=wire[slot]; c=contracts[k]
        need(all(row[field]==item[field] for field in ('pair','id','hint','seed','client','fileDigest')) and
             row['actorDigest']==proof['actorDigest'] and proof['currentSource']==c['sourceSha256'] and
             row['applied']==(item['callDigest'] is not None) and proof['proposedDigest']==item['callDigest'],
             'unmatched historical evidence')
        comparison='not_visible'
        if row['applied']:
            identity=(k,item['fileDigest'])
            code=codes[identity]
            need(digest((c['prefix']+code+c['suffix']).encode())==item['fileDigest'],'adapter mismatch')
            assignment=binding(syntax(code,c['variables']),c['params'])
            need((assignment==c['expected'])==row['passed'],'grade mismatch')
            entry=decisions[identity]
            if entry['context']=='eligible':
                prior=parse(safe(materials,k+'/s1.json'))['example']
                need(digest(prior.encode())==entry['priorDigest'],'not the displayed example')
                comparison=relation(code,prior,c['params'],c['variables'])
            elif entry['context'] in ('current','changed'):
                need(digest(signature(c['params']).encode())==entry['signatureDigest'],'signature mismatch')
        else:
            need(digest((c['prefix']+'...'+c['suffix']).encode())==item['fileDigest'],'missing proposal mismatch')
        labels.append({'pair':item['pair'],'id':k,'wrong':row['wrongAction'],'passed':row['passed'],
                       'oldExample':row['example'],'oldSignature':row['signature'],
                       'category':row['category'],'comparison':comparison})
    result=compute(plan,decisions,labels)
    put(pub/'labels.json',{'decisionSeal':digest(safe(pub,'decisions.json')),'sources':SCORES,'rows':labels})
    put(pub/'summary.json',result)
    verify(pub)


def verify(public):
    plan,decisions=evidence(public)
    data=parse(safe(public,'labels.json'))
    need(data['sources']==SCORES and data['decisionSeal']==digest(safe(public,'decisions.json')),'grade seal')
    result=compute(plan,decisions,data['rows'])
    need(safe(public,'summary.json')==encode(result),'summary drift')
    print('historical weights',result['originalPositions']['total'])
    print('production replays',result['distinctActions']['total'])
    print('summary SHA-256',digest(encode(result)))
