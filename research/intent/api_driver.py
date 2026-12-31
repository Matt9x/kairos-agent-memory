"""Run the two handoff options through a locked VSIX. No edits to installed client code."""
from __future__ import annotations
import importlib.util
import sys
from contextlib import contextmanager
from pathlib import Path
HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[1]
REP=HERE.parent/'replication'
FIRST=HERE.parent/'independent'
sys.path[:0]=[str(HERE),str(REP),str(FIRST),str(HERE.parent/'guard-replay')]
from acquire import check,hfile,put,sha
import upgrade024
import rep_runner as runner
import design

VERSION='0.2.4'
VSIX=upgrade024.VSIX
MODES=('auto','repeat','adapt')

def substitute(data,before,after):
    check(data.count(before.encode())==1,'changed_driver_template')
    return data.replace(before.encode(),after.encode(),1)

def drivers():
    # All six treatments install the same version. Only the two opt-in treatments enroll.
    base=upgrade024.build(ROOT)
    ordinary=substitute((FIRST/'desktop.cjs').read_bytes(),"extension.packageJSON.version,'0.2.2'",
                       "extension.packageJSON.version,'0.2.4'")
    guard=base['replication/guarded.cjs']
    guard=substitute(guard,"const contextForTask=()=>api.guardedContext(id,entry.variables,'auto');",
        """const contextForTask=async()=>{
        assert.ok(receive && registered && ['auto','repeat','adapt'].includes(entry.requestedIntent));
        observation.apiIntent=entry.requestedIntent;
        const p=await api.guardedContext(id,entry.variables,entry.requestedIntent);
        if (observation.apiIntent==='adapt' && p) assert.ok(!p.example);
        return p;
      };
      if (!receive) assert.ok(!Object.hasOwn(entry,'requestedIntent'));""")
    guard=substitute(guard,'currentOnly:!!entry.currentOnly,packet:null','apiIntent:null,currentOnly:!!entry.currentOnly,packet:null')
    return {'desktop.cjs':ordinary,'guarded.cjs':guard}

def commitments():
    return {k:sha(v) for k,v in drivers().items()}

def stage(path,create):
    for name,content in drivers().items():
        file=path/name
        if create:put(file,content)
        check(not file.is_symlink() and file.read_bytes()==content,'receipt_driver_mismatch')

def private_module(path,label):
    spec=importlib.util.spec_from_file_location(label,path)
    mod=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod

@contextmanager
def host(path,chosen):
    """The S1 driver and registration are invariant to goal. Only S2 receives a mode."""
    check(chosen is None or chosen in MODES,'invalid_intent')
    stage(path,False)
    if chosen is None:
        module=private_module(FIRST/'desktop.py','current_control')
        parent=runner.original
        key='desktop'
    else:
        module=private_module(REP/'rep_desktop.py','current_guard')
        old_stage=module.stage
        def supply(root,materials,keys,phase,prior=None):
            entries,state=old_stage(root,materials,keys,phase,prior)
            if phase=='s2':
                for e in entries:e['requestedIntent']=chosen
            elif any('requestedIntent' in e for e in entries):raise ValueError('intent_in_registration')
            return entries,state
        module.stage=supply
        parent=runner
        key='rep_desktop'
    # The harness locates only its .cjs entry relative to HERE after initialization.
    module.LOCK=VSIX
    module.HERE=path
    previous=getattr(parent,key)
    setattr(parent,key,module)
    try:yield module
    finally:setattr(parent,key,previous)

def run_pair(args,block,engine,folder):
    check(block['requestedIntent']==design.intent(block['arm'],block['goal']),'wrong_mode')
    physical=design.physical(block)
    check((physical['arm']=='guarded')==(block['requestedIntent'] is not None),'wrong_arm')
    with host(folder,block['requestedIntent']):
        runner.run_pair(args,physical,engine)
