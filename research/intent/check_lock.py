"""Offline verification of the pre-acquisition plan. No release or trial access."""
import json
from pathlib import Path
import re
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import acquire
from acquire import check, hfile, read


def audit():
    checkpoint = read(HERE / 'checkpoint.json')
    for name, expected in checkpoint['locks'].items():
        check(name in {'acquire.py', 'inventory.py', 'source-plan.json', 'SELECTION.zh-CN.md'}
              and hfile(HERE / name) == expected, 'lock_changed')
    check(len(checkpoint['locks']) == 4, 'missing_lock')
    rows = acquire.inputs()
    ex = acquire.PLAN['excluded']
    prior = [read(HERE.parent / name / 'source-plan.json') for name in ('independent','replication')]
    check([len(t['candidates']) for t in prior] == [108,124], 'prior_cohorts')
    owners = set()
    names = set()
    normal = lambda s: re.sub('[-_.]+', '-', s.lower())
    for cohort in prior:
        owners.update(cohort['excluded']['owners'])
        for r in cohort['candidates']:
            owners.add(r['repo'].lower().split('/')[0])
            names.add(normal(r['distribution']))
    for project, size in [('new-probes',111), ('new-semantic',303)]:
        table = read(HERE.parent / project / 'evidence/releases.json')['rows']
        check(len(table) == size, 'js_prelist_changed')
        for r in table:
            names.add(normal(r['package']))
            for key in ('old','next'):
                repo = (r.get(key) or {}).get('repository')
                if repo:
                    owners.add(repo.lower().split('/')[0])
    check(owners <= set(ex['owners']) and names <= {normal(n) for n in ex['blockedPackages']}, 'exclusions')
    check(len(rows) == len({t['repo'].lower().split('/')[0] for t in rows}) == 160, 'owners')
    check(len({normal(t['distribution']) for t in rows}) == 160, 'package_names')
    return dict(prelisted=len(rows), excludedOwners=len(ex['owners']), dependencies=len(ex['inputSha256']),
                releaseIdentityVerified=False, materialChecksPerformed=False)


if __name__ == '__main__':
    print(json.dumps(audit(), sort_keys=True))
