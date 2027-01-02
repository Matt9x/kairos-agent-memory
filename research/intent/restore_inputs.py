"""Rebuild only the selected files from pinned archives or explicitly enabled public HTTPS."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys
from urllib.parse import quote
import warnings

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import inventory
import materials as m
from verify_inputs import audit
from acquire import check,read,put,sha,retrieve


def restore(base,archives):
    audit()
    base=base.resolve()
    check(not base.is_relative_to(HERE.parents[1]) and not base.exists(),'require_new_private_folder')
    if archives is not None:
        archives=archives.resolve(strict=True)
        check(archives.is_dir() and not base.is_relative_to(archives),'separate_output')
    base.mkdir(parents=True)
    for key,row in m.catalog().items():
        info=m.make(row)
        for era,phase,adapter,metadata in [('old','s1','first','host'),('new','s2','last','brief')]:
            project=m.P[row['parent']]
            pin=project[era]
            name=row[era+'Path']
            if archives is not None:
                with inventory.archive(project,archives,era) as bundle:
                    files=inventory.names(bundle)
                    source=inventory.source(bundle,name)
                    notice=bundle.read(files[pin['licensePath']])
            else:
                address='https://raw.githubusercontent.com/'+project['repo']+'/'+pin['commit']+'/'
                source=retrieve(address+quote(name),655360)
                notice=retrieve(address+quote(pin['licensePath']),150000)
            check(sha(source)==row[era+'Sha'] and sha(notice)==pin['licenseSha256'],'archive_mismatch')
            put(base/'licenses'/key/(era+'.txt'),notice)
            put(base/'tasks'/key/phase/'policy.py',source)
            put(base/'tasks'/key/phase/'adapter.py',info[adapter])
            put(base/'tasks'/key/(phase+'.json'),info[metadata])
    put(base/'tasks'/'index.json',read(HERE/'material-index.json'))
    return audit(fixtures=base/'tasks',notices=base/'licenses')


if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('--out',required=True,type=Path)
    source=p.add_mutually_exclusive_group(required=True)
    source.add_argument('--archives',type=Path)
    source.add_argument('--online',action='store_true')
    args=p.parse_args()
    check(__debug__ and sys.flags.isolated and sys.flags.no_site and sys.flags.dont_write_bytecode,'use_isolated_python')
    with warnings.catch_warnings():
        warnings.simplefilter('ignore',SyntaxWarning)
        print(json.dumps(restore(args.out,args.archives),sort_keys=True))
