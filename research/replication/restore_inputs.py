"""Recreate selected inputs and notices in a new private folder, without reranking."""
import argparse
from pathlib import Path
import sys
import json
from urllib.parse import quote

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from acquire import check, read, put, retrieve, sha, hfile
import inventory
import materials
from verify_inputs import audit


def restore(base, archives=None):
    audit()
    check(not base.exists() and not base.resolve().is_relative_to(HERE.parents[1]), 'new_private_output_only')
    base.mkdir(parents=True)
    for key, row in materials.catalog().items():
        scene = materials.make(row)
        project = materials.P[row['parent']]
        for era, phase, wrapper, meta in [('old','s1','first','host'), ('new','s2','last','brief')]:
            pin = project[era]
            wanted = [row[era+'Path'], pin['licensePath']]
            if archives is not None:
                with inventory.archive(project, archives, era) as z:
                    members = inventory.names(z)
                    source, notice = (z.read(members[name]) for name in wanted)
            else:
                prefix = 'https://raw.githubusercontent.com/' + project['repo'] + '/' + pin['commit'] + '/'
                source, notice = (retrieve(prefix+quote(name), 655360) for name in wanted)
            check(sha(source) == row[era+'Sha'] and sha(notice) == pin['licenseSha256'], 'wrong_upstream_bytes')
            put(base / 'licenses' / key / (era+'.txt'), notice)
            put(base / 'tasks' / key / phase / 'policy.py', source)
            put(base / 'tasks' / key / phase / 'adapter.py', scene[wrapper])
            put(base / 'tasks' / key / (phase+'.json'), scene[meta])
    put(base / 'tasks/index.json', read(HERE / 'material-index.json'))
    for entry in read(HERE / 'commit-bytes.json'):
        check(hfile(base / 'licenses' / entry['id'] / (entry['era']+'.txt')) == entry['notice'], 'notice_changed')
    return audit(fixtures=base / 'tasks')


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('--out', type=Path, required=True)
    source = p.add_mutually_exclusive_group(required=True)
    source.add_argument('--archives', type=Path)
    source.add_argument('--online', action='store_true')
    args = p.parse_args()
    print(json.dumps(restore(args.out, args.archives), sort_keys=True))
