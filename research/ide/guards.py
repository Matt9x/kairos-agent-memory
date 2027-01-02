"""Run the actual desktop editor guards in an isolated generated workspace."""
import sys,shutil
from pathlib import Path
import argparse
sys.path.insert(0,str(Path(__file__).resolve().parent))
from vscode_lab import initialize,run_process,executable,load,put,HERE

def guards(home,pack):
    initialize(home,pack)
    put(home/'control.json',dict(phase='guards',node=shutil.which('node.exe'),python=sys.executable))
    args=[str(executable()),'--user-data-dir='+str(home/'profile'),'--extensions-dir='+str(home/'extensions'),
          '--skip-release-notes','--skip-welcome','--disable-telemetry','--disable-updates','--disable-background-networking',
          '--disable-gpu','--new-window','--disable-extensions','--disable-workspace-trust',
          '--extensionDevelopmentPath='+str(pack/'extension'),
          '--extensionTestsPath='+str(HERE/'guard-runner.cjs'),str(home/'fixture')]
    run_process(home,args,'state-checks.log',180)
    result=load(home/'session-guards.json')
    assert result['ok'] and len(result['checks'])==18
    print('editor guard checks passed',len(result['checks']))

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('--out',type=Path,required=True)
    p.add_argument('--pack',type=Path,required=True)
    args=p.parse_args()
    guards(args.out.resolve(),args.pack.resolve())
