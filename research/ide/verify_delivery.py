"""Verify an extracted local delivery with the Python standard library only.

Use python -I -B -S tools/verify_delivery.py from the delivered folder.
Rechecks submitted files, analysis and package contents. Does not import editor,
upstream, generated or model code and does not replay the live IDE or libraries.
"""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import sys
import zipfile
sys.path.insert(0,str(Path(__file__).resolve().parent))
import recheck, effect_analysis, diagnostics, iteration_metrics
from behavior import review

def require(ok,code):
    if not ok:raise ValueError(code)

def sha(data):return hashlib.sha256(data).hexdigest()
def load(path):return recheck.decode(path.read_bytes())
def same(a,b):
    if isinstance(a,dict) and isinstance(b,dict):return a.keys()==b.keys() and all(same(a[k],b[k]) for k in a)
    if isinstance(a,(list,tuple)) and isinstance(b,(list,tuple)):return len(a)==len(b) and all(same(x,y) for x,y in zip(a,b))
    if type(a) is float and type(b) is float:return abs(a-b)<=1e-8
    return type(a) is type(b) and a==b

def packages(root,ev):
    vsix=root/'kairos-call-memory.vsix'
    signing=load(ev/'final/sessions.json')['versions']['vsix']
    require(signing['0.2.2']==sha(vsix.read_bytes()),'wrong_vsix')
    with zipfile.ZipFile(vsix) as z:
        require(z.testzip() is None and len(z.namelist())==len(set(z.namelist())),'corrupt_vsix')
        require(json.loads(z.read('extension/package.json'))['version']=='0.2.2','version')
        files={p.relative_to(root).as_posix():p for p in (root/'runtime').rglob('*') if p.is_file()}
        require(set(files)=={n[len('extension/'):] for n in z.namelist() if n.startswith('extension/runtime/')},'runtime_roster')
        require(all(z.read('extension/'+k)==p.read_bytes() for k,p in files.items()),'runtime_mismatch')
    jb=root/'kairos-call-evidence.zip'
    require(sha(jb.read_bytes())==load(ev/'pycharm/sessions.json')['packageSha256'],'wrong_jetbrains')
    with zipfile.ZipFile(jb) as z:
        require(z.testzip() is None and len(z.namelist())==1 and z.namelist()[0].endswith('.jar'),'jb_contents')
    with zipfile.ZipFile(root/'Source.zip') as z:
        prefix='kairos-agent-memory/'
        manifest=load(ev/'source-sha256.json')
        names=[n for n in z.namelist() if not n.endswith('/')]
        require(len(names)==len(manifest) and set(names)=={prefix+k for k in manifest},'source_roster')
        require(all(sha(z.read(prefix+k))==v for k,v in manifest.items()),'source_hash')
        for file in (root/'tools').rglob('*.py'):
            require(z.read(prefix+'research/ide/'+file.relative_to(root/'tools').as_posix())==file.read_bytes(),'checker_source')
        require(z.read(prefix+'docs/ide.zh-CN.md')==(root/'使用指南.zh-CN.md').read_bytes(),'guide')
    guards=load(ev/'controls/editor-guards.json')
    require(guards['ok'] and len(guards['checks'])==18 and all(x['passed'] for x in guards['checks']),'editor_guards')
    check=load(ev/'controls/restricted.json')
    require(not check['trusted'] and not check['extensionActive'],'trust')
    for k in ['vscode','pycharm']:
        native=load(ev/'controls/delivery.json')['cases'] if k=='vscode' else load(ev/'pycharm/sessions.json')['observations']
        counts=Counter(t['status' if k=='vscode' else 'expectedStatus'] for t in native)
        require(counts==dict(eligible=20,changed=10,unavailable=4),'native_scenarios')
        require(all(t.get('verified',t.get('matchesExpectation')) for t in native),'controls')
    require(len(load(ev/'controls/pycharm-guards.json')['observations'][0]['guardChecks'])==12,'pycharm_guards')
    exchanges=load(ev/'controls/pycharm-exchange.json')['observations']
    require([x['response'] for x in exchanges]==['saved','abstained','rejected','rejected','superseded'],'exchange')
    print('OK  packages, runtime, source files and controls')

def primary(rows,summary):
    for arm,aggregate in summary['arms'].items():
        group=[r for r in rows if r['arm']==arm]
        require(len(group)==aggregate['n']==96,'primary_count')
        for metric in ('tokens','inputTokens','outputTokens','passed','applied','evidence','delivered','usedOldSyntax'):
            require(sum(r[metric] for r in group)==aggregate[metric],'primary_sums')
    for c in summary['comparisons'].values():
        key=lambda r:(r['repo'],r['model'],r['seed'])
        a,b=[{key(r):r['passed'] for r in rows if r['arm']==arm} for arm in (c['candidate'],c['reference'])]
        require(len(a)==96 and a.keys()==b.keys(),'primary_pairs')
        diff=[int(a[k])-int(b[k]) for k in a]
        require(diff.count(1)==c['wins'] and diff.count(-1)==c['losses'] and diff.count(0)==c['ties'],'primary_wins')
        require(abs(sum(diff)/96-c['passDelta']['estimate'])<1e-12,'primary_delta')

def main(root):
    manifest=load(root/'SHA256SUMS.json')['files']
    actual={p.relative_to(root).as_posix():p for p in root.rglob('*') if p.is_file() and p!=root/'SHA256SUMS.json'}
    require(set(actual)==set(manifest),'file_roster')
    require(all(not p.is_symlink() and sha(p.read_bytes())==manifest[k] for k,p in actual.items()),'hash')
    ev=root/'evidence'
    packages(root,ev)
    contracts=recheck.read_contracts(ev/'contracts.json')
    require(sha((ev/'behavior/contracts.json').read_bytes())=='9b2da950727d3f976a882857fd30d88abacfff16abf23905960dbf075693f8c1','behavior_contracts')
    totals={}
    sessions=0
    for folder,count,n in [('vscode',480,20),('effects',600,20),('behavior',256,16),
                           ('iteration',240,8),('final',240,8),('pycharm',24,1)]:
        home=ev/folder
        rows=recheck.records(home/'rows.jsonl')
        submitted=recheck.records(home/'submissions.jsonl')
        spec=contracts if folder!='behavior' else load(home/'contracts.json')['cases']
        stats=recheck.verify(spec,rows,submitted)
        require(stats['rows']==count and stats['pairs']==n,'incomplete')
        content=list(rows.values())
        require(all(r['inputTokens']+r['outputTokens']==r['tokens'] for r in content),'token_cost')
        summary=load(home/'summary.json')
        info=load(home/'sessions.json')
        if folder!='pycharm':
            require(len(info['entries'])==n and all(s['newApp'] and s['newExtensionHost'] and
                s['completedBeforeNextStart'] and s['installedVsix'] for s in info['entries']),'no_restart')
            require(all(not r['delivered'] for r in content if r['category']=='migration'),'stale_delivery')
            sessions+=n
        if folder=='vscode':
            require(summary['inputSha256']==sha((home/'rows.jsonl').read_bytes()),'primary_input')
            primary(content,summary)
        if folder=='effects':
            computed=effect_analysis.analyze(content)
            computed['inputSha256']=sha((home/'rows.jsonl').read_bytes())
            require(same(computed,summary),'effects_summary')
            d=diagnostics.compute(content,{r['id'] for r in totals['vscode']})
            require(same(d,load(ev/'diagnostics.json')),'diagnostics')
        if folder=='behavior':
            review.validate(content,load(home/'order.json'),load(home/'controls.json'))
            require(same(review.summarize(content),summary),'behavior_summary')
        if folder in ('iteration','final'):
            versions=['0.2.0','0.2.1' if folder=='iteration' else '0.2.2']
            require(same(iteration_metrics.compare(content,versions),summary),'iteration_summary')
        if folder=='pycharm':
            require(info['distinctJvms'] and info['headless'] and info['unitTestMode'],'jvm')
            ref={(r['id'],r['model'],r['seed']):r for r in totals['vscode'] if r['arm']=='mapped_plus'}
            for r in content:
                old=ref[r['id'],r['model'],r['seed']]
                require(r['requestHash']==old['requestHash'] and r['sameSavedBytes']==(r['fileDigest']==old['fileDigest']),'jb_parity')
            for k in ('passed','tokens','applied','sameSavedBytes'):require(summary[k]==sum(r[k] for r in content),'jb_sums')
        totals[folder]=content
        print('OK ',folder,'rows',count,'applied',stats['applied'],'static passes',stats['passed'])
    print('OK ',len(manifest),'file hashes,',sessions,'desktop restart pairs and one two-JVM study')
    print('Rechecked saved bindings and receipts. Live systems and third-party libraries were not run.')

if __name__=='__main__':
    ap=argparse.ArgumentParser()
    ap.add_argument('--root',type=Path,default=Path(__file__).resolve().parents[1])
    main(ap.parse_args().root.resolve())
