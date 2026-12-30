"""Windows PyCharm Platform integration test. All writes go to a new isolated work directory."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
import zipfile

from build import ARCHIVE, HERE, build, compile_java, isolated_env, java, product

JUNIT = 'b016ef6b1c3454d6d7c2c88ce081dabf289699686af6622d6e4e2e1b54b4a2fc'
def write(path, obj):
    with path.open('x',encoding='utf8',newline='\n') as out:
        json.dump(obj,out,ensure_ascii=False,indent=2)
        out.write('\n')


def scenario(stage):
    key = 'quota'
    if stage==1:
        spec={'key':key,'example':'api(value, limit=cap)','sourceId':'symbol:policy.py#quota'}
        code='def quota(value, limit):\n    return value[:limit]\n'
    else:
        spec={'key':key,'guardTests':True}
        code='def quota(value, capacity):\n    return value[:capacity]\n'
    adapter='# kairos: quota\ndef adapt(api, value, cap):\n    return '+spec.get('example','...')+'\n'
    return spec,adapter.encode(),code.encode()


def prepare(opts, stage):
    inputs=[]
    if opts.fixtures:
        folders=[p for p in sorted(opts.fixtures.iterdir()) if p.is_dir() and re.fullmatch('k[0-9a-f]{10}',p.name)]
        if opts.limit: folders=folders[:opts.limit]
        if not folders: raise ValueError('No public workspace fixtures')
        for folder in folders:
            spec = json.loads((folder/('s%d.json'%stage)).read_bytes())
            assert spec['key']==folder.name
            policy=folder/('s%d'%stage)/'policy.py'
            missing = stage == 2 and opts.manifest and opts.catalog[folder.name].get('scenario')=='deleted-file'
            assert missing == (not policy.is_file())
            inputs.append((spec,(folder/('s%d'%stage)/'adapter.py').read_bytes(),
                           None if missing else policy.read_bytes()))
    else: inputs.append(scenario(stage))
    for spec,adapter,policy in inputs:
        root=opts.work/'projects'/spec['key']
        if stage==1:
            root.mkdir()
            subprocess.run(['git','init','-q'],cwd=root,check=True,timeout=15,
                env={**isolated_env(opts.work/'profile'),'GIT_CONFIG_NOSYSTEM':'1','GIT_CONFIG_GLOBAL':os.devnull,
                     'GIT_TERMINAL_PROMPT':'0'})
        for name,data in [('adapter.py',adapter),('policy.py',policy)]:
            path=root/name
            if path.is_symlink() or not path.resolve().is_relative_to(opts.work):
                raise ValueError('Unexpected private test path')
            if data is None:
                assert stage==2 and name=='policy.py' and path.is_file()
                path.unlink()
            else:
                path.write_bytes(data)
    rows=[case[0] for case in inputs]
    assert len({r['key'] for r in rows})==len(rows)
    write(opts.work/('input%d.json'%stage),rows)
    return rows


def check(opts):
    ide=opts.ide
    deadline=time.monotonic()+1200
    if opts.bridge_dir:
        if not opts.fixtures or not opts.bridge_dir.is_dir() or opts.bridge_dir.is_relative_to(opts.work):
            raise ValueError("Provide a separate empty exchange directory with --fixtures")
        if any(opts.bridge_dir.glob("*.request.*")) or any(opts.bridge_dir.glob("*.response.*")):
            raise ValueError("Existing requests or responses in exchange directory")
    info=product(ide)
    if opts.fixtures and not opts.manifest: raise ValueError("Provide --manifest for the fixture contract")
    opts.catalog={r['id']:r for r in json.loads(opts.manifest.read_bytes())['cases']} if opts.manifest else {}
    if hashlib.sha256(opts.junit.read_bytes()).hexdigest()!=JUNIT:
        raise ValueError("Expected checksum-pinned JUnit Platform Console Standalone 1.11.4")
    folder=opts.work
    folder.mkdir(parents=True)
    profile=folder/'profile'
    profile.mkdir()
    for name in ('config','system','logs','plugins','classes'):
        (profile/name).mkdir()
    for name in ('data','projects'):
        (folder/name).mkdir()
    bundle=folder/'kairos-call-evidence.zip'
    package_hash=build(ide,bundle)
    with zipfile.ZipFile(bundle) as z:
        assert z.namelist()==[ARCHIVE+'/lib/'+ARCHIVE+'.jar']
        z.extractall(profile/'plugins')
    launch=info['launch'][0]
    libraries=[ide/'lib'/jar for jar in launch['bootClassPathJarNames']]+[
              ide/'lib/testFramework.jar',opts.junit,profile/'classes']
    compile_java(ide,HERE/'tests',profile/'classes',profile,libraries)
    env=isolated_env(profile)
    opens=re.findall(r'--add-opens=[^\s]+',(ide/'bin/pycharm.bat').read_text(encoding='utf8'))
    options=['-Xmx1600m','-Dfile.encoding=UTF-8','-Djava.awt.headless=true',
             '-Djava.util.prefs.PreferencesFactory=io.kairos.ide.MemoryPreferences',
             '-Didea.vendor.name=JetBrains','-Didea.platform.prefix=Python','-Didea.home.path='+str(ide),
             '-Didea.config.path='+str(profile/'config'),'-Didea.system.path='+str(profile/'system'),
             '-Didea.log.path='+str(profile/'logs'),'-Didea.plugins.path='+str(profile/'plugins'),
             '-Dplugin.path='+str(profile/'plugins'/ARCHIVE),'-Djava.io.tmpdir='+str(profile/'temp'),
             '-Duser.home='+str(profile/'home'),'-Djna.boot.library.path='+str(ide/'lib/jna/amd64'),
             '-Djava.system.class.loader=com.intellij.util.lang.PathClassLoader',
             '-Didea.no.platform.update=true','-Didea.disable.plugin.update=true','-Didea.disable.statistics=true',
             '-Dintellij.platform.runtime.repository.path='+str(ide/'modules/module-descriptors.dat'),
             '-Xbootclasspath/a:'+str(ide/'lib/nio-fs.jar'),*opens]
    first=prepare(opts,1)
    write(profile/'config/kairos-host.json',dict(enabled=True,worktrees=[
        str(folder/'projects'/r['key']) for r in first],node=shutil.which('node'),python=sys.executable,
        host=str(opts.host),storeDirectory=str(folder/'data'),intent='adapt'))
    reports=[]
    for i,phase in enumerate(('remember','deliver'),1):
        if i==2: prepare(opts,i)
        output=folder/('observed%d.json'%i)
        cmd=[java(ide,'java'),*options,'-cp',os.pathsep.join(map(str,libraries)),
             'io.kairos.ide.PlatformCheck',str(folder/('input%d.json'%i)),str(folder/'projects'),phase,str(output)]
        if i==2 and opts.bridge_dir: cmd.append(str(opts.bridge_dir))
        path=folder/('platform%d.log'%i)
        with path.open('xb') as log:
            timeout=deadline-time.monotonic() if opts.bridge_dir else 90+len(first)*30
            proc=subprocess.run(cmd,env=env,cwd=profile,timeout=timeout,
                                stdout=log,stderr=subprocess.STDOUT,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
        diagnostics = path.read_text(encoding='utf8',errors='replace')
        if (proc.returncode or not output.exists() or 'Exception in thread' in diagnostics or
                'ERROR:' in diagnostics or 'KAIROS DISPOSED' not in diagnostics):
            raise RuntimeError('PyCharm platform test failed during '+phase)
        report=json.loads(output.read_bytes())
        assert report['application'].endswith('ApplicationImpl') and report['headless'] and report['unitTestMode']
        assert len(first)==len(report['observations'])
        assert all(row['selected'] and row['editor'].endswith('.EditorImpl') for row in report['observations'])
        reports.append(report)
        print('IDE',phase,len(first),'complete',flush=True)
    assert reports[0]['pid']!=reports[1]['pid']
    results=[]
    for spec,before,after in zip(first,*[v['observations'] for v in reports],strict=True):
        assert spec['key']==before['key']==after['key']
        assert spec['example'] in before['header']
        visible=after['header']
        hit='Call checked  |  ' in visible
        changed='Evidence changed  |  ' in visible
        signature='  |  Current: api(' in visible
        unavailable='Current evidence unavailable' in visible
        assert sum((hit,changed,unavailable))==1 and signature!=unavailable
        assert (spec['example'] in visible)==hit
        label=opts.catalog.get(spec['key'],{'category':'migration'})
        expected='eligible'
        if label['category']=='migration' or label.get('scenario') in ('rename-keyword','positional-only'):
            expected='changed'
        if label.get('scenario') in ('rename-target','deleted-file','ambiguous','malformed'):
            expected='unavailable'
        status='eligible' if hit else 'changed' if changed else 'unavailable'
        results.append(dict(key=spec['key'],category=label['category'],eligible=hit,changed=changed,current=signature,
            unavailable=unavailable,oldBodyShown=spec['example'] in visible,expectedStatus=expected,
            matchesExpectation=expected==status,elapsedMs=after['elapsedMs']))
        if 'response' in after:
            results[-1].update(response=after['response'],exchangeMs=after['exchangeMs'])
        if 'guardChecks' in after:
            assert len(after['guardChecks'])==12
            results[-1].update(guardChecks=after['guardChecks'])
    brief=dict(ide=info['name'],build=info['buildNumber'],version=info['version'],
               plugin=reports[0]['pluginId'],pluginVersion=reports[0]['pluginVersion'],
               packageSha256=package_hash,headless=True,unitTestMode=True,distinctJvms=True,
               jbr=info['launch'][0]['javaExecutablePath'],observations=results)
    write(folder/'summary.json',brief)
    assert all(row['matchesExpectation'] for row in results), "A delivery differed from the independent case label"
    print('PASS',len(results),'changed',sum(r['changed'] for r in results))


if __name__=='__main__':
    ap=argparse.ArgumentParser()
    for key in ('ide','junit','work','host'):
        ap.add_argument('--'+key,type=lambda value:Path(value).resolve(),required=True)
    ap.add_argument('--fixtures',type=lambda value:Path(value).resolve())
    ap.add_argument('--manifest',type=lambda value:Path(value).resolve())
    ap.add_argument('--bridge-dir',type=lambda value:Path(value).resolve())
    ap.add_argument('--limit',type=int)
    check(ap.parse_args())
