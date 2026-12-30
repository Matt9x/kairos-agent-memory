"""Launch the stock headless PyCharm platform test in isolated work dirs and one local-only assistant."""
from pathlib import Path
import argparse, json, os, sys, shutil, subprocess
HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[1]
sys.path.insert(0,str(ROOT/'research'/'utility'))
from local_model import LocalModel, MODELS

if __name__=='__main__':
    p=argparse.ArgumentParser()
    for name in ('host','work','bridge','fixtures','junit','ide'):p.add_argument('--'+name,required=True,type=lambda x:Path(x).resolve())
    args=p.parse_args()
    if args.work.exists() or args.bridge.exists():raise FileExistsError('A new trial needs fresh directories')
    args.bridge.mkdir(parents=True)
    model=MODELS[0]
    engine=LocalModel(args.host,model)
    try:
        engine.ask('Write a call api(data) where data is a single positional value.',['write'],8801)
        assert engine.resident()['gpuBytes']>=3900000000
        cmd=[sys.executable,'-B','-u',str(ROOT/'integrations/jetbrains/test_platform.py'),
           '--ide',str(args.ide),'--work',str(args.work),'--fixtures',str(args.fixtures),
           '--manifest',str(HERE/'cases.json'),'--bridge-dir',str(args.bridge),
           '--junit',str(args.junit),'--host',str(ROOT/'dist/host/bin.js')]
        worker=subprocess.Popen([shutil.which('node'),str(HERE/'jb-assistant.cjs'),str(args.bridge),
            str(args.host),model,'30101'],cwd=ROOT,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
        try:
            subprocess.run(cmd,check=True,cwd=ROOT,timeout=1260)
            assert worker.wait(timeout=60)==0
        finally:
            if worker.poll() is None:
                (args.bridge/'STOP').touch()
                try:worker.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    worker.terminate()
                    worker.wait(timeout=15)
    finally:engine.unload()
