"""Split predeclared public acquisition into strictly old-only and post-lock phases."""
from __future__ import annotations
import argparse, collections, concurrent.futures, importlib.util, json, re, hashlib
from pathlib import Path
from zipfile import BadZipFile
from urllib.parse import quote

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
PLAN_SHA = '07fb837d299c3b47f9475c66145d07de5f04634b9b3b4a4f6b95da278dd756b2'


def pinned_legacy():
    raw = (HERE / 'source-plan.json').read_bytes()
    if hashlib.sha256(raw).hexdigest() != PLAN_SHA:
        raise ValueError('plan_changed')
    plan = json.loads(raw)
    rel = 'research/independent/acquire.py'
    if hashlib.sha256((ROOT / rel).read_bytes()).hexdigest() != plan['excluded']['inputSha256'][rel]:
        raise ValueError('acquirer_changed')
    spec = importlib.util.spec_from_file_location('baseline_public_only', ROOT / rel)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod, plan


legacy, PLAN = pinned_legacy()
read, sha, put, check, hfile, encode = legacy.read, legacy.sha, legacy.put, legacy.check, legacy.hfile, legacy.encode
Skip, retrieve = legacy.Skip, legacy.retrieve


def inputs():
    ex = PLAN['excluded']
    for path, pin in ex['inputSha256'].items():
        check(hfile(ROOT / path) == pin, 'exclusion_or_input_drift')
    seen = set(ex['owners'])
    normal = lambda name: re.sub(r'[-_.]+','-',name.lower())
    blocked = {normal(name) for name in ex['blockedPackages']}
    result = []
    for i, c in enumerate(PLAN['candidates'], 1):
        owner = c['repo'].lower().split('/')[0]
        check(owner not in seen and normal(c['distribution']) not in blocked, 'overlap')
        check(re.fullmatch(r'[\w-]+/[\w.-]+', c['repo']) and re.fullmatch(r'[\w.-]+', c['distribution']), 'name')
        blocked.add(normal(c['distribution']))
        seen.add(owner)
        result.append(dict(index=i, **c))
    return result


def acquire(row, cache, era, online):
    if not row.get('accepted', True):
        return row
    folder = cache / ('p%03d' % row['index'])
    stage = 'metadata'
    try:
        path = folder / 'dates.json'
        if not path.exists():
            check(online and era == 'old', 'missing_dates')
            raw = retrieve('https://pypi.org/pypi/' + row['distribution'] + '/json', 16 * 1024**2)
            put(path, legacy.dates(json.loads(raw), row['repo'], PLAN['cutoffs']))
        old, new = read(path)
        stage = era
        record = legacy.snapshot(folder, old if era == 'old' else new, row['repo'], era, PLAN, online)
        if era == 'new':
            check(record['commit'] != row['old']['commit'], 'same_commit')
        return {**row, era:record, 'accepted':True}
    except (Skip, BadZipFile, KeyError, ValueError, EOFError) as error:
        return dict(**{k:row[k] for k in ('index','distribution','repo')}, accepted=False, stage=stage,
                    reason=str(error) if isinstance(error, Skip) else type(error).__name__)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('era', choices=('old', 'new'))
    parser.add_argument('--base', type=Path, required=True)
    parser.add_argument('--download', action='store_true')
    args = parser.parse_args()
    base = args.base.resolve()
    check(not base.is_relative_to(ROOT), 'private_cache_only')
    rows = inputs()
    old_manifest = base / 'old-acquisition.json'
    out = old_manifest
    cache = base / 'archives'
    if args.era == 'new':
        frozen = read(old_manifest)
        check(frozen['plan'] == PLAN_SHA, 'plan')
        for row, prev in zip(rows, frozen['projects'], strict=True):
            check(row.items() <= prev.items(), 'old_identity')
            if prev['accepted']:
                check(acquire(row, cache, 'old', False) == prev, 'old_changed')
        rows = frozen['projects']
        old = base / 'inventory'
        check(hfile(old / 'old.json') == hfile(HERE / 'old-inventory.json'), 'inventory_changed')
        for rec, item in zip((r for r in rows if r['accepted']), read(old / 'old.json'), strict=True):
            check(rec['index'] == item['index'] and item['inventory'] ==
                  hfile(old / ('old-%03d.json' % rec['index'])), 'old_templates_changed')
        out = base / 'acquisition.json'
    if not args.download:
        results = read(out)
        check(results['plan'] == PLAN_SHA, 'plan')
        for row, result in zip(rows, results['projects'], strict=True):
            check(all(row[k] == result[k] for k in ('index','distribution','repo')), 'identity')
            if result['accepted']:
                check(acquire(row, cache, args.era, False) == result, 'cache_mismatch')
        print('verified', args.era, len(rows))
        return
    check(not out.exists(), 'output_already_frozen')
    first = next(r for r in rows if r.get('accepted', True))
    probe = acquire(first, cache, args.era, True)
    check(probe.get('reason') != 'transport', 'transport_unavailable')
    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
        results = []
        process = lambda r: probe if r == first else acquire(r, cache, args.era, True)
        for i, result in enumerate(pool.map(process, rows), 1):
            results.append(result)
            if i % 10 == 0:
                print(args.era, i, collections.Counter(r.get('reason', 'accepted') for r in results), flush=True)
    check(any(r['accepted'] for r in results), 'no_accepted')
    put(out, dict(plan=PLAN_SHA, projects=results))
    print(args.era, len(results), collections.Counter(r.get('reason', 'accepted') for r in results), hfile(out))


if __name__ == '__main__':
    main()
