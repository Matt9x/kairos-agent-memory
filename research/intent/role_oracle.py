"""Pass iff the saved file delivers each named input to its intended current parameter."""
from __future__ import annotations
from pathlib import Path
import sys
HERE=Path(__file__).resolve().parent
sys.path[:0]=[str(HERE), str(HERE.parent/'ide'),str(HERE.parent/'utility')]
from acquire import check
from utility_oracle import verify
import recheck

def original_route(entry,attempt):
    """Judge the actual attempt against the old *role mapping* on today's source."""
    if not attempt:return False
    old={**entry['original'],'oldCall':entry['old']['example'],'newCall':entry['old']['example']}
    return bool(verify(old,entry['policy'].decode('utf-8-sig'),attempt)['passed'])

def contract_check(row,twin,source):
    from materials import make,task_for
    a,b=make(row),make(twin)
    ka,kb=row['wording'],twin['wording']
    prior=ka['prior']
    check(prior==ka['roles']==kb['prior'] and set(prior)==set(kb['roles'])
          and sorted(prior.values())==sorted(kb['roles'].values()),'different_inputs')
    diff=[k for k in prior if prior[k]!=kb['roles'][k]]
    check(len(diff)==2 and set(diff)==set(row['swap']) and
          prior[diff[0]]==kb['roles'][diff[1]] and prior[diff[1]]==kb['roles'][diff[0]],'wrong_inversion')
    check(a['host']==b['host'] and a['first']==b['first'] and a['last']==b['last'] and
          a['brief']=={**b['brief'],'request':a['brief']['request']} and
          a['brief']['request']!=b['brief']['request'],'unmatched_pair')
    expected=prior
    check(recheck.destinations(a['host']['example'],a['brief']['variables'],row['newParams'])==expected,
          'incompatible_history')
    for actual,scene,counter in [(row,a,b),(twin,b,a)]:
        task=task_for(actual)
        check(recheck.destinations(scene['target'],task['variables'],actual['newParams'])==actual['wording']['roles'],
              'different_reference')
        check(verify(task,source,scene['target'])['passed'] and
              not verify(task,source,counter['target'])['passed'],'reference_or_negative_control')
        check(verify(task,source,scene['host']['example'])['passed']==(actual is row),'invalid_history')
    return True

def controls():
    source='def route(left, right, *, scale=1):\n    return scale * (left - right)\n'
    prior='api(north, south)'
    keep=dict(symbol='route',variables=['south','north'],oldCall=prior,newCall=prior)
    swap=dict(keep,newCall='api(right=north, left=south)')
    entry=dict(original=keep,old=dict(example=prior),policy=source.encode())
    for call,before,after in [('api(north,south)',True,False),
                               ('api(right=south, left=north)',True,False),
                               ('api(south,right=north)',False,True),
                               ('api(left=south, right=north)',False,True),
                               ('api(north, north)',False,False),('api(south)',False,False),
                               ('api(left=north,right=1)',False,False),('api(probe(),south)',False,False)]:
        check(verify(keep,source,call)['passed']==before and
              verify(swap,source,call)['passed']==after and
              original_route(entry,call)==before,'self_check_failed')
    return 8
