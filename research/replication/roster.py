"""Owner priority and fixed fallback order. Only the safety review file is authored later."""
from pathlib import Path
import argparse, collections, sys
sys.path.insert(0, str(Path(__file__).resolve().parent))
from inventory import HERE, PLAN, read, put, check, hfile, rank


def selected(shortlist, review):
    rules = PLAN['rules']
    check(hfile(shortlist) == review['shortlist'], 'shortlist_drift')
    table = sorted(read(shortlist), key=lambda t: rank('owner', t['repo'].lower()))
    skips = review['reject']
    reject = {(r['index'], r['category'], r['position']) for r in skips}
    check(len(reject) == len(skips) and all(r['why'] for r in skips), 'exclusion_log')
    chosen, seen, encountered = [], set(), set()

    def take(category, quota):
        for item in table:
            if not quota or len(chosen) == rules['cap']:
                break
            owner = item['repo'].lower().split('/')[0]
            if owner in seen:
                continue
            for pos, row in enumerate(r for r in item['choices'] if r['category'] == category):
                key = (item['index'], category, pos)
                if key in reject:
                    encountered.add(key)
                    continue
                uid = 'k' + rank('task', row['repo'], row['oldPath'], row['symbol'])[:10]
                chosen.append({**row, 'id':uid})
                seen.add(owner)
                quota -= 1
                break

    for group, goal in zip(rules['order'], rules['quota'], strict=True):
        take(group, goal)
    for group in rules['order']:
        take(group, rules['cap'] - len(chosen))
    check(encountered == reject, 'unused_exclusion')
    unselected = [dict(index=t['index'], why='cap_reserve' if t['choices'] else 'no_verified_pair')
                  for t in table if t['repo'].lower().split('/')[0] not in seen]
    return dict(selected=sorted(chosen, key=lambda r:r['parent']), skips=skips+unselected,
                lock=review['shortlist'], crossOwners=PLAN['excluded']['owners'])


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    for name in ('shortlist', 'review', 'out'):
        p.add_argument('--'+name, type=Path, required=True)
    args = p.parse_args()
    result = selected(args.shortlist, read(args.review))
    put(args.out, result)
    print('roster', collections.Counter(t['category'] for t in result['selected']), hfile(args.out))
