"""Two disjoint question packs for independent reconstruction. Never sign a human decision."""
import argparse
from collections import Counter
import random
import sys
from pathlib import Path
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import materials as m
from acquire import read, check, put, hfile

PANELS=('signature','definition')
GOALS=('keep','swap')
STATES={'resolved','ambiguous','unknown'}


def stage(base):
    root=base.resolve()
    check(not root.is_relative_to(HERE.parents[1]),'private_only')
    blind=root/'blind'
    private=root/'correspondence'
    check(not blind.exists() and not private.exists(),'fresh_directory_required')
    bank={g:m.catalog(g) for g in GOALS}
    notes=read(HERE/'definitions.json')
    rng=random.SystemRandom()
    for panel in PANELS:
        questions=[]
        keys={}
        codes=rng.sample(range(100000,1000000),2*m.COUNT)
        subjects=[(key,g) for key in bank['keep'] for g in GOALS]
        rng.shuffle(subjects)
        for (key,g),code in zip(subjects,codes,strict=True):
            row=bank[g][key]
            ticket='r'+str(code)
            text=row['wording']['request']
            labels=m.variables(row,row['wording']['roles'])
            item=dict(ticket=ticket,repo=row['repo'],api=row['symbol'],parameters=row['newParams'],
                      variables=labels,request=text)
            if panel=='definition':
                check(not any(v in notes[key] for v in labels),'question_specific_gloss')
                item.update(definition=notes[key])
            questions.append(item)
            keys[ticket]=dict(id=key,goal=g)
        file=blind/panel/'questions.json'
        put(file,questions)
        put(private/(panel+'.json'),dict(items=keys,hash=hfile(file)))
        print(panel,len(questions),hfile(file))


def score(base,files):
    # Read only when both questionnaires have been independently sealed.
    bank={g:m.catalog(g) for g in GOALS}
    doc={'schema':'intent-reconstruction/1','reviewers':'agents','humanCount':0,'panels':{}}
    merged={}
    for panel,path in zip(PANELS,files,strict=True):
        questions=base/'blind'/panel/'questions.json'
        locked=read(base/'correspondence'/(panel+'.json'))
        items=locked['items']
        check(locked['hash']==hfile(questions),'changed_questions')
        answers=read(path)
        lookup={row['ticket']:row for row in answers}
        check(len(answers)==len(lookup)==2*m.COUNT and lookup.keys()==items.keys(),'response_set')
        details=[]
        for q in read(questions):
            ref=q['ticket']
            key,goal=items[ref]['id'],items[ref]['goal']
            task=bank[goal][key]
            wording=task['wording']
            check(q['request']==wording['request'] and q['api']==task['symbol'] and
                  q['repo']==task['repo'] and q['variables']==m.variables(task,wording['roles'])
                  and q['parameters']==task['newParams'],'identity')
            if panel=='definition':check(q['definition']==read(HERE/'definitions.json')[key],'gloss')
            row=lookup[ref]
            check(set(row)=={'ticket','answer','state'} and row['state'] in STATES,'response_format')
            proposed=row['answer']
            if row['state']=='unknown':
                check(proposed in (None,{}),'unknown_answer')
                label='unknown'
            else:
                check(type(proposed) is dict and set(proposed)<={p[0] for p in task['newParams']}
                      and sorted(proposed.values())==sorted(q['variables']),'answer_domain')
                if row['state']=='ambiguous':label='ambiguous'
                elif proposed==wording['roles']:label='matched'
                else:label='disagreed'
            details.append(dict(id=key,goal=goal,label=label))
            merged.setdefault((key,goal),{})[panel]=label
        details.sort(key=lambda d:(d['id'],d['goal']))
        doc['panels'][panel]=dict(questionHash=hfile(questions),answerHash=hfile(path),
                                  counts=Counter(r['label'] for r in details),details=details)
    check(len(merged)==2*m.COUNT and all(set(d)==set(PANELS) for d in merged.values()),'coverage')
    doc['paired']=Counter(r['signature']+'-'+r['definition'] for r in merged.values())
    return doc


if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('mode',choices=('stage','score'))
    p.add_argument('--base',type=Path,required=True)
    for field in ('signature','definition','out'):p.add_argument('--'+field,type=Path)
    a=p.parse_args()
    check(__debug__ and sys.flags.isolated and sys.flags.no_site and sys.flags.dont_write_bytecode,'use_isolated_python')
    if a.mode=='stage':
        check(not(a.signature or a.definition or a.out),'stage_only')
        stage(a.base)
    else:
        check(a.signature and a.definition and a.out,'all_responses_required')
        report=score(a.base,[a.signature,a.definition])
        put(a.out,report)
        print(report['paired'])
