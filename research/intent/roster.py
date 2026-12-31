"""Recover exact owner/tier priority from the private static shortlist and the recorded decisions."""
import argparse
from pathlib import Path
import sys
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import inventory as inv
from acquire import check, hfile, read, put
check(inv.HERE == HERE, 'wrong_inventory')


def visit(items):
    for tier, cap in enumerate(inv.PLAN['rules']['maxPerOwner']):
        for item in sorted(items, key=lambda t: inv.rank('owner', t['repo'].lower())):
            choices = [row for row in item['choices'] if row['rank'][0] == tier]
            check(len(choices) <= cap and sorted(choices,key=lambda r:r['rank']) == choices, 'ordering')
            for position, option in enumerate(choices):
                yield item, tier, position, option


def selected(shortlist, review):
    check(hfile(shortlist) == review['shortlist'], 'shortlist_changed')
    items = read(shortlist)
    check([(i['index'],i['repo']) for i in items] == [(p['index'],p['repo']) for p in inv.PROJECTS],
          'unexpected_candidate')
    skipped = {(s['index'],s['tier'],s['position']):s['why'] for s in review['reject']}
    check(len(skipped) == len(review['reject']) and all(skipped.values()), 'missing_rejection')
    chosen, seen, used = [], set(), set()
    for item,tier,position,option in visit(items):
        if len(chosen) >= inv.PLAN['rules']['cap']:
            break
        owner = item['repo'].split('/')[0].casefold()
        if owner in seen:
            continue
        slot = item['index'],tier,position
        if slot in skipped:
            used.add(slot)
            continue
        check(option['parent'] == item['index'] and option['repo'] == item['repo'], 'changed_owner')
        check(option['category']=='repeat' and not option['roleChange'] and
              inv.tier(*option['swap'])==tier, 'intent_contract')
        uid = 'k'+inv.rank('task', option['repo'], option['oldPath'], option['symbol'])[:10]
        chosen.append(dict(option,id=uid))
        seen.add(owner)
    check(used == set(skipped), 'unused_rejection')
    check(len({r['id'] for r in chosen}) == len(chosen) == len(seen), 'repeated_identity')
    unused=[]
    for item in items:
        if item['repo'].split('/')[0].casefold() in seen:
            continue
        n=sum(s['index']==item['index'] for s in review['reject'])
        why=('no_eligible_pair' if not item['choices'] else
             'all_choices_rejected' if n == len(item['choices']) else 'cap_reserve')
        unused.append(dict(index=item['index'],why=why))
    return dict(selected=sorted(chosen,key=lambda r:r['parent']), skips=review['reject']+unused,
                lock=review['shortlist'],crossOwners=inv.PLAN['excluded']['owners'])


if __name__ == '__main__':
    p=argparse.ArgumentParser()
    for arg in ('shortlist','review','out'):
        p.add_argument('--'+arg,type=Path,required=True)
    args=p.parse_args()
    result=selected(args.shortlist,read(args.review))
    put(args.out,result)
    print('roster',len(result['selected']),hfile(args.out))
