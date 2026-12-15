"""Offline byte checks for three recorded Kairos artifacts. Python standard library only."""
import hashlib
import json
import os
from pathlib import Path
import stat
import sys

CATALOG = json.loads(r"""{
  "schema": "kairos-portable-evidence/v1",
  "references": [
    {
      "id": "recovery-v23",
      "kind": "offline-replay",
      "revision": "a9ae03c356164480daec649fd9ad23db1d2da413",
      "recipe": "node examples/recovery/build.mjs",
      "output": "dist/kairos-recovery.html",
      "artifact": {
        "file": "Kairos-Recovery.html",
        "bytes": 24626,
        "sha256": "ff952def42aeb43e0fe25129af6fc829764ea153c1df13d93a384fc14df9c4ad"
      },
      "source": {
        "file": "kairos-recovery-explainer-v23.bundle",
        "bytes": 266252,
        "sha256": "853ebf83b04801754485e65e07b265ac1cdfa3c4e1fc5406471dce451cf24c24"
      }
    },
    {
      "id": "lab-v30",
      "kind": "offline-replay",
      "revision": "6028e36d32259f38e8f62ab81fe4556be7b616c0",
      "recipe": "node examples/recovery/build.mjs --lab",
      "output": "dist/kairos-lab.html",
      "artifact": {
        "file": "Kairos-Lab.html",
        "bytes": 47642,
        "sha256": "d943ea30984244e3ff514d42dd6a3c4b2a3786a33361a9a594b67c97cb94b68b"
      },
      "source": {
        "file": "kairos-conflict-replay-v30.bundle",
        "bytes": 309161,
        "sha256": "0a490765adeaa2b60272eea1df4845a071fc68d18e9a2d74865594c94b195821"
      }
    },
    {
      "id": "review-v36",
      "kind": "review-receipt",
      "revision": "a8eeeedac4f0147343b6a9291d5887c001cb04c3",
      "recipe": "node evaluation/review.mjs all --json",
      "output": "stdout JSON",
      "artifact": {
        "file": "Kairos-Review-36.json",
        "bytes": 7504,
        "sha256": "fa754ca2d1e1191ae92d2e5daf9e7cba18d24f5f9a4934268bd836dbd0fc187e"
      },
      "source": {
        "file": "kairos-verify-selection-v36.bundle",
        "bytes": 362301,
        "sha256": "2619f79016e40674739f9edd3a535d69c9b53de0740b5c12da109152391d1fe4"
      }
    }
  ]
}
""")
LIMIT = 1024 * 1024
NOTICE = ('Bytes are compared with an unsigned catalog. This does not rerun the '
          'experiment, identify the producer, validate a signature, or establish publication.')
USAGE = 'Usage: python3 -B portable_verify.py [--list | recovery-v23 | lab-v30 | review-v36] [--source] [--json]'


def same_file(file_stat):
    # These attributes detect ordinary replacement during this read; the
    # policy is a byte comparison, not a claim about an atomic snapshot.
    return (file_stat.st_dev, file_stat.st_ino, file_stat.st_size,
            file_stat.st_mtime_ns, file_stat.st_ctime_ns)


def read_digest(directory, filename):
    # The CLI calls this only with its fixed catalog basenames. Reject
    # symbolic links rather than reading a target elsewhere on the computer.
    if not filename or Path(filename).name != filename:
        return {'status': 'not-regular'}
    path = directory / filename
    try:
        before = path.lstat()
        if not stat.S_ISREG(before.st_mode):
            return {'status': 'not-regular'}
        if before.st_size > LIMIT:
            return {'status': 'over-limit'}
        flags = os.O_RDONLY | getattr(os, 'O_BINARY', 0) | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_NONBLOCK', 0)
        fd = os.open(path, flags)
        try:
            opened = os.fstat(fd)
            if not stat.S_ISREG(opened.st_mode):
                return {'status': 'not-regular'}
            if same_file(opened) != same_file(before):
                return {'status': 'changed-during-read'}
            sha = hashlib.sha256()
            size = 0
            while True:
                chunk = os.read(fd, min(65536, LIMIT + 1 - size))
                if not chunk:
                    break
                size += len(chunk)
                if size > LIMIT:
                    return {'status': 'over-limit'}
                sha.update(chunk)
            after = os.fstat(fd)
        finally:
            os.close(fd)
        if size != before.st_size or same_file(after) != same_file(before) or same_file(path.lstat()) != same_file(before):
            return {'status': 'changed-during-read'}
        return {'status': 'read', 'sha256': sha.hexdigest(), 'bytes': size}
    except FileNotFoundError:
        return {'status': 'missing'}
    except OSError:
        return {'status': 'read-error'}


def compare(table, directory, item, part):
    expected = item[part]
    result = read_digest(directory, expected['file'])
    row = {'file': expected['file'], **result}
    if result['status'] != 'read':
        return row
    fingerprint = (result['sha256'], result['bytes'])
    if fingerprint == (expected['sha256'], expected['bytes']):
        return {**row, 'status': 'match'}
    other = [r['id'] for r in table['references'] if r['id'] != item['id']
             and (r[part]['sha256'], r[part]['bytes']) == fingerprint]
    if other:
        return {**row, 'status': 'different-reference', 'also_matches': other}
    return {**row, 'status': 'digest-mismatch'}


def check(table, directory, item, source):
    content = compare(table, directory, item, 'artifact')
    bundle = compare(table, directory, item, 'source') if source else {
        'file': item['source']['file'], 'status': 'not-checked',
    }
    good = content['status'] == 'match' and (not source or bundle['status'] == 'match')
    mode = 'content-and-source-match' if source else 'content-match'
    return {
        'schema': table['schema'], 'assessment': mode if good else 'not-verified', 'reference': item,
        'artifact': content, 'source': bundle, 'reran_experiment': False, 'identity_verified': False, 'notice': NOTICE,
    }


def print_report(report):
    loc = report['reference']
    print(loc['id'] + ' / ' + report['assessment'])
    print('Reference Git revision: ' + loc['revision'])
    for part in ('artifact', 'source'):
        row = report[part]
        label = part + ': ' + row['file'] + ' — ' + row['status']
        if row.get('also_matches'):
            label += ' (' + ', '.join(row['also_matches']) + ')'
        print(label)
        if row['status'] not in ('match', 'not-checked'):
            print('  Expected SHA-256: ' + loc[part]['sha256'])
            if 'sha256' in row:
                print('  Observed SHA-256: ' + row['sha256'])
    print('Historical reproduction: ' + loc['recipe'])
    print(NOTICE)


def main(argv):
    allowed = {x['id']: x for x in CATALOG['references']}
    positional = [a for a in argv if a not in ('--json', '--source')]
    json_out = '--json' in argv
    source = '--source' in argv
    action = positional[0] if len(positional) == 1 else '--list' if not positional else ''
    error = action not in {*allowed, '--list'} or len(argv) != len(set(argv)) or (source and action == '--list')
    if error:
        if json_out:
            print(json.dumps({'schema': CATALOG['schema'], 'error': USAGE}, indent=2))
        else:
            print(USAGE, file=sys.stderr)
        return 2
    if action == '--list':
        if json_out:
            print(json.dumps(CATALOG, indent=2, ensure_ascii=False))
        else:
            for item in CATALOG['references']:
                print(item['id'] + ' · ' + item['artifact']['file'] + ' · ' + item['revision'])
        return 0
    result = check(CATALOG, Path(__file__).resolve().parent, allowed[action], source)
    if json_out:
        print(json.dumps(result, indent=2, ensure_ascii=False))
    else:
        print_report(result)
    return int(result['assessment'] == 'not-verified')


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
