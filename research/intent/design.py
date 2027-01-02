"""Factorial assignment for the independent intent stress test. No eligibility inputs."""
from __future__ import annotations
from collections import Counter
from itertools import product
from random import Random
import hashlib
import re

CLIENTS=('codex','opencode')
ARMS=('none','date','m4','current','guarded','choice')
SEEDS=(97101,97102)
GOALS=('keep','swap')
HINTS=(False,True)
SEED=202612316
def check(test,reason):
    if not test:raise ValueError(reason)

def rank(*items):
    return hashlib.sha256(('|'.join(map(str,('separate-direction-1',*items)))).encode()).hexdigest()

def intent(arm,goal):
    if arm=='guarded':return 'auto'
    if arm=='choice':return 'repeat' if goal=='keep' else 'adapt'
    return None

def physical(block):
    return {k:(block['physicalArm'] if k=='arm' else block[k])
            for k in ('arm','client','hint','seed','ids','pair')}

def allocation(keys):
    keys=list(keys)
    check(0<len(keys)<=16 and len(set(keys))==len(keys) and
          all(re.fullmatch(r'k[0-9a-f]{10}',k) for k in keys),'invalid_ids')
    # Each subject stays in one editor cohort, with no more than eight open projects.
    panels=2 if len(keys)>8 else 1
    ordered=sorted(keys,key=lambda k:rank('panel',k))
    groups=[ordered[j::panels] for j in range(panels)]
    rng=Random(SEED)
    batches=[]
    for hint in HINTS:
        pending=[]
        for ci,client in enumerate(CLIENTS):
            for pi,panel in enumerate(groups):
                layout=list(ARMS)
                rng.shuffle(layout)
                for si,seed in enumerate(SEEDS):
                    chunk=[]
                    ids=sorted(panel,key=lambda k:rank('within',client,seed,k))
                    for period,arm in enumerate(layout if not si else reversed(layout),1):
                        # Neighboring goals within each arm, opposite order in the second seed.
                        flip=(ci+pi+si+ARMS.index(arm)+int(hint))%2
                        for order,goal in enumerate(GOALS[::-1] if flip else GOALS,1):
                            chunk.append(dict(arm=arm,physicalArm='guarded' if arm=='choice' else arm,
                                requestedIntent=intent(arm,goal),goal=goal,period=2*(period-1)+order,
                                panel=pi+1,ids=ids,client=client,seed=seed,hint=hint))
                    pending.append(chunk)
        rng.shuffle(pending)
        for chunk in pending:
            for b in chunk:batches.append(dict(pair=len(batches)+1,**b))
    return batches

def validate(blocks,keys):
    keys=list(keys)
    check(blocks==allocation(keys),'allocation_changed')
    observed=Counter((k,b['client'],b['hint'],b['seed'],b['arm'],b['goal']) for b in blocks for k in b['ids'])
    check(observed==Counter(product(keys,CLIENTS,HINTS,SEEDS,ARMS,GOALS)),'missing_or_repeated_cell')
    positions=Counter()
    for n,b in enumerate(blocks,1):
        check(b['pair']==n and 0<len(b['ids'])<=8,'pair_or_size')
        for k in b['ids']:positions[k,b['client'],b['hint'],b['arm'],b['goal']]+=b['period']
    check(set(positions.values())=={13},'unbalanced_periods')
    return True
