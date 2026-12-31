"""Exercise production selection, permission and API-intent receipts on inert controls only."""
from __future__ import annotations
import sys, argparse
from contextlib import contextmanager
from pathlib import Path
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import api_driver
from acquire import put,check,hfile,encode,read
from role_oracle import controls

SOURCE='def route(left, right):\n    return left - right\n'
UPDATE='def route(left, right):\n    return left - right + 1\n'
PRIOR='api(north, south)'
PROPOSALS=('api(right=south,left=north)','api(south,north)')
IDS=['k9000000001','k9000000002']

def stage(base):
    for key in IDS:
        target=base/key
        meta=dict(key=key,sourceId='symbol:policy.py#route')
        header=f'# kairos: {key}\ndef adapt(api, north, south):\n    return '
        for phase,expression,source in [('s1',PRIOR,SOURCE),('s2','...',UPDATE)]:
            fields=dict(**meta,example=PRIOR) if phase=='s1' else dict(**meta,
                id=key,variables=['north','south'],placeholder='...')
            put(target/phase/'adapter.py',(header+expression+'\n').encode())
            put(target/phase/'policy.py',source.encode())
            put(target/(phase+'.json'),fields)

def omitted_bytes():
    # Separate inert trial. Include neither an S2 intent field nor a third API argument.
    body=api_driver.upgrade024.build(api_driver.ROOT)['replication/guarded.cjs']
    return api_driver.substitute(body,"api.guardedContext(id,entry.variables,'auto')",
                                 "api.guardedContext(id,entry.variables)")

@contextmanager
def exercise(a,mode):
    if mode!='omitted':
        with api_driver.host(a.assets/'driver',mode) as driver:yield driver
        return
    root=a.out/'default-driver'
    put(root/'guarded.cjs',omitted_bytes())
    driver=api_driver.private_module(api_driver.REP/'rep_desktop.py','no_third_argument')
    driver.HERE=root
    driver.LOCK=api_driver.VSIX
    driver.verify_pack(a.pack)
    yield driver

def run(a):
    check(__debug__ and sys.flags.no_site and sys.flags.isolated and sys.dont_write_bytecode,'isolated')
    check(not a.out.exists() and not a.out.is_relative_to(api_driver.ROOT),'new_directory')
    check(controls()==8,'grammar')
    api_driver.stage(a.assets/'driver',False)
    for mode in (None,'auto','repeat','adapt'):
        with api_driver.host(a.assets/'driver',mode) as driver:
            driver.verify_pack(a.pack)
    check(len(omitted_bytes())>0,'default_control')
    if a.check_only:
        print('Verified four launch modes, omitted intent control and package. No editor launch.')
        return
    test=a.out/'fixtures'
    stage(test)
    output=dict(extension=api_driver.VSIX,drivers=api_driver.commitments(),
                defaultDriver=api_driver.sha(omitted_bytes()),outcomes={},receipts={})
    for mode in (None,'auto','repeat','adapt','omitted'):
        label=mode or 'control'
        def seed(k,root,observed):
            check(not observed['packet'] and not observed.get('apiIntent'),'seed_disclosure')
            return dict(id=k)
        def action(k,root,observed):
            check(observed.get('apiIntent')==(None if mode=='omitted' else mode),'no_intent_receipt')
            packet=observed['packet']
            if mode is None:check(not packet,'unsolicited_context')
            elif mode in ('adapt','omitted'):
                check(packet['status']=='current' and 'example' not in packet and
                      packet['evidence']['signature']=='api(left, right)','adapt')
            else:
                check(packet['status']=='eligible' and packet['example']==PRIOR and
                      'evidence' not in packet,'extension_did_not_offer_prior')
            return dict(id=k,code=PROPOSALS[IDS.index(k)])
        home=a.out/label
        with exercise(a,mode) as driver:
            pair=driver.paired(home,a.pack,test,IDS,'current' if not mode else 'guarded',seed,action)
        before,after=pair['seed'],pair['receive']
        check(after['extensionVersion']==api_driver.VERSION and after['production'] and after['installed']
             and not before['production'] and before['exitedNs']<after['startedNs']
             and before['hostExitObserved'] and after['hostExitObserved'] and
             before['appPid']!=after['appPid'] and before['pid']!=after['pid'],'version')
        apply=mode not in ('repeat','auto')
        events=after['events']
        check([e['applied'] for e in events]==[True,apply] and
              [e.get('guardReason') for e in events]==[None,None if apply else 'ROLE_CONFLICT'],'wrong_gate')
        output['outcomes'][label]=[e['applied'] for e in events]
        output['receipts'][label]=dict(editor=after['version'],distinctApps=before['appPid']!=after['appPid'],
            distinctHosts=before['pid']!=after['pid'],production=after['production'],pair=hfile(home/'pair.json'),
            intent=[e.get('apiIntent') for e in events],
            status=[e.get('status') for e in events])
        print('control',label,output['outcomes'][label],flush=True)
    put(a.out/'smoke.json',output)
if __name__=='__main__':
    parser=argparse.ArgumentParser()
    for name in ('pack','assets','out'):
        parser.add_argument('--'+name,type=lambda v:Path(v).resolve(),required=True)
    parser.add_argument('--check-only',action='store_true')
    run(parser.parse_args())
