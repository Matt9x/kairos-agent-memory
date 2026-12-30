"""Read-only cohort checks. Optional archive and fixture checks never import project code."""
from __future__ import annotations
import argparse
from collections import Counter
import json
from pathlib import Path
import re
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import acquire as a
import inventory as inv
import materials as m
import roster
import recheck
from utility_oracle import verify
from acquire import read, sha, hfile, check, encode

PINS = {
    'acquisition.json': '4ead60d9d4774267ada1efdadce4461d6af8edee2414a92d5cbb5f16205dec51',
    'old-inventory.json': '1e24b60d35c269c35864b47f724e726312d0ebedeeb8955c6647f115cb72f423',
    'review.json': 'c49841d6c0fc70ce46160c6c060145397ffea45a50be341e078967a40bcce90f',
    'dates.json': 'cb897137a52d6a57fd9f9f1cab81cd06fcdcc15fdf451f25fed65e59f1b9f498',
    'material-index.json': '88c3b8cde6549d4207a48ffa06a1d116d112329cc3bed019e71cb9dd805a8454',
    'commit-bytes.json': '322b9466f75a1a9db9799d252b8d105f1415716c068fe99c6dbd80d608ca9618',
}
OLD = '58a287673ce3cb9c66b248897c207ecbc1caeb3fa95e70efee87aec1274dc987'


def population():
    for rel, pin in PINS.items():
        check(hfile(HERE / rel) == pin, 'changed_input:' + rel)
    plan = a.PLAN
    prior = read(HERE.parent / 'independent/source-plan.json')
    check(len(prior['candidates']) == 108, 'prior_python')
    excluded = set(prior['excluded']['owners'])
    excluded.update(p['repo'].lower().split('/')[0] for p in prior['candidates'])
    for name, size in [('new-probes', 111), ('new-semantic', 303)]:
        listing = read(HERE.parent / name / 'evidence/releases.json')
        check(len(listing['rows']) == size, 'prior_js')
        excluded.update(listing['exclusions']['owners'])
        for row in listing['rows']:
            for key in ('old', 'next'):
                repo = (row.get(key) or {}).get('repository')
                if repo:
                    excluded.add(repo.lower().split('/')[0])
    check(excluded <= set(plan['excluded']['owners']), 'missing_exclusion')
    projects = read(HERE / 'acquisition.json')
    check(projects['plan'] == a.PLAN_SHA, 'plan')
    old = {entry['index'] for entry in read(HERE / 'old-inventory.json')}
    for row, project in zip(a.inputs(), projects['projects'], strict=True):
        check(row.items() <= project.items(), 'project_identity')
        check((row['index'] in old) == (project['accepted'] or project['stage'] == 'new'), 'old_population')
        if not project['accepted']:
            continue
        x, y = project['old'], project['new']
        check(x['commit'] != y['commit'] and x['published'] < y['published'], 'release_order')
        check(tuple(map(int, x['version'].split('.'))) < tuple(map(int, y['version'].split('.'))), 'version_order')
        check(x['published'][:10] < '2023-01-01' and y['published'][:10] < plan['cutoffs'][1], 'cutoff')
        for state in (x, y):
            version = state['version']
            check(state['repo'] == row['repo'] and re.fullmatch('[0-9a-f]{40}', state['commit']), 'release_identity')
            check(state['tag'] in [p.format(version=version, version_=version.replace('.', '_'))
                                   for p in plan['tagPatterns']], 'bad_tag')
            check(state['license'] in {'Apache-2.0','MIT','BSD-2-Clause','BSD-3-Clause','ISC'}, 'notice_type')
    return len(old)


def audit_cache(base):
    check(hfile(base / 'old-acquisition.json') == OLD, 'old_downloads')
    check(hfile(base / 'acquisition.json') == PINS['acquisition.json'], 'acquisition')
    inv.check_old(base / 'inventory')
    check(roster.selected(base / 'shortlist.json', read(HERE / 'review.json')) == read(HERE / 'roster.json'),
          'reranked_owners')
    for p in read(base / 'old-acquisition.json')['projects']:
        if not p['accepted']:
            continue
        for era in (('old', 'new') if p['index'] in m.P else ('old',)):
            c = m.P.get(p['index'], p)
            with inv.archive(c, base / 'archives', era) as z:
                check(a.legacy.notice(z).items() <= c[era].items(), 'archive_notice')


def checked_bytes(row, material, era, root):
    key = row['id']
    stage, wrapper, meta = ('s1','first','host') if era == 'old' else ('s2','last','brief')
    folder = root / key
    paths = (folder / stage / 'policy.py', folder / stage / 'adapter.py', folder / (stage + '.json'))
    check(all(p.is_file() and not p.is_symlink() and p.resolve().is_relative_to(root.resolve()) for p in paths),
          'fixture_location')
    raw, local, detail = [p.read_bytes() for p in paths]
    check(sha(raw) == row[era+'Sha'] and local == material[wrapper] and detail == encode(material[meta]), 'fixture_bytes')
    text = raw.decode('utf-8-sig')
    original = era == 'old'
    expression = material['host']['example'] if original else material['target']
    check(verify(m.task_for(row, original), text, expression)['passed'], 'bad_call')
    functions = [fn for fn in inv.symbols(raw) if fn['symbol'] == row['symbol']]
    check(len(functions) == 1 and functions[0]['params'] == row[era+'Params']
          and functions[0]['line'] == row[era+'Line'], 'declaration')
    return functions[0]['body']


def audit(base=None, fixtures=None):
    old = population()
    catalog = m.catalog()
    if base:
        audit_cache(base)
        fixtures = base / 'tasks'
    dates = read(HERE / 'dates.json')
    index = read(HERE / 'material-index.json')
    commits = read(HERE / 'commit-bytes.json')
    check(set(catalog) == set(dates) and list(catalog) == [i['key'] for i in index], 'material_order')
    if fixtures:
        check(hfile(fixtures / 'index.json') == PINS['material-index.json'], 'staged_index')
    expected = []
    classes, truth, changes, fallbacks = Counter(), Counter(), 0, []
    for info in index:
        key = info['key']
        row = catalog[key]
        owner = row['repo'].split('/')[0].lower()
        project, scene = m.P[row['parent']], m.make(row)
        check(owner not in a.PLAN['excluded']['owners'], 'excluded_owner')
        check(dates[key] == dict(date=project['old']['published'][:10], version=project['old']['version']), 'date')
        if dates[key]['date'] >= a.PLAN['cutoffs'][0]:
            fallbacks.append(row['parent'])
        prior, current = (row['wording'][name] for name in ('prior','roles'))
        old_call = scene['host']['example']
        previous = recheck.destinations(old_call, list(prior.values()), row['newParams'])
        check(recheck.destinations(old_call, list(prior.values()), row['oldParams']) == prior, 'old_binding')
        check(recheck.destinations(scene['target'], list(current.values()), row['newParams']) == current, 'new_binding')
        group = row['category']
        changed = set(prior) != set(current)
        check(changed == row['roleChange'] and len(set(prior)^set(current)) <= 1, 'requirements')
        check((previous != prior) == (group == 'migration'), 'classification')
        if group == 'migration' and changed:
            check(previous is None, 'changed_request_still_binds')
            changes += 1
        if group == 'repeat':
            check(prior == current, 'repeat')
        if group == 'transfer':
            optional = {n for n, _, required in row['newParams'] if not required}
            check(changed and (set(prior)^set(current)) <= optional, 'transfer')
        why = 'not-bindable' if previous is None else 'compatible' if previous == prior else 'destinations-changed'
        check(info == dict(key=key, category=group, oldClaim=why, first=sha(scene['first']), last=sha(scene['last']),
                           prior=sha(encode(scene['host'])), brief=sha(encode(scene['brief'])),
                           old=row['oldSha'], current=row['newSha']), 'incorrect_index')
        classes[group] += 1
        truth[why] += 1
        if base:
            m.confirmation(row, base / 'archives')
        bodies = []
        for era in ('old','new'):
            pin = project[era]
            expected.append(dict(id=key, era=era, commit=pin['commit'], source=row[era+'Sha'],
                                 notice=pin['licenseSha256']))
            if fixtures:
                bodies.append(checked_bytes(row, scene, era, fixtures))
        if bodies:
            check(bodies[0] != bodies[1], 'unchanged')
    check(expected == commits, 'commit_proofs')
    if base:
        check(read(base / 'proofs/manifest.json') == expected, 'local_proofs')
    return dict(candidates=len(a.PLAN['candidates']), old=old, releases=len(m.P), owners=len(catalog),
                categories=classes, oldBinding=truth, changedMigrationRoles=changes, laterOldWindow=fallbacks,
                immutableSnapshots=len(commits), archivesChecked=bool(base), stagedBytesChecked=bool(fixtures))


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    location = p.add_mutually_exclusive_group()
    location.add_argument('--base', type=Path)
    location.add_argument('--tasks', type=Path)
    args = p.parse_args()
    print(json.dumps(audit(args.base, args.tasks), sort_keys=True))
