"""In-memory behavior checks. A submitted expression is parsed as a variable assignment only."""
from __future__ import annotations
import argparse, contextlib, io, os, sys, warnings
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
from installed import PROBES, ORDER, check, data, load, lab, cases, recheck

# Reviewed argument names for these specific, non-network, in-memory fixtures.
# Empty/missing streams or uncontrolled filesystem destinations are not allowed.
ALLOWED={
    'b-starlette-file':'path filename headers media_type content_disposition_type status_code',
    'sci-04':'n replace random_state ignore_index axis frac',
    'b-fastapi-encode':'obj include exclude by_alias exclude_none exclude_defaults exclude_unset sqlalchemy_safe',
    'b-pydantic-dict':'include exclude by_alias exclude_none exclude_defaults exclude_unset',
    'c09-stable':'value plus',
    'sci-13':'image footprint mask',
    'c01-change':'total allowed_methods connect redirect read other status status_forcelist',
    'sci-16':'G source target weight',
    'b-attrs-convert':'inst recurse filter retain_collection_types',
    'c13-stable':'number currency locale group_separator numbering_system currency_digits decimal_quantization format_type',
    'sci-07':'a shape order copy',
    'c10-stable':'input output',
    'c05-change':'__s parse_float',
    'b-rich-layout':'width min_width max_width height max_height',
    'sci-09':'x tick_labels showmeans showfliers showbox showcaps patch_artist',
    'c11-stable':'_alias',
}

def isolate(path):
    check(__debug__ and sys.flags.isolated and sys.dont_write_bytecode,'use_python_I_B')
    path=path.resolve()
    path.mkdir(parents=True)
    for k in list(os.environ):
        if k.upper() not in {'WINDIR','SYSTEMROOT','SYSTEMDRIVE','COMSPEC','PATH','PATHEXT','PROGRAMFILES',
                             'PROGRAMFILES(X86)','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE','PROGRAMDATA'}:
            del os.environ[k]
    for name in ('USERPROFILE','HOME','APPDATA','LOCALAPPDATA','TEMP','TMP','TMPDIR','MPLCONFIGDIR','XDG_CACHE_HOME'):
        os.environ[name]=str(path)
    os.environ.update(MPLBACKEND='Agg',OPENBLAS_NUM_THREADS='1',OMP_NUM_THREADS='1',MKL_NUM_THREADS='1')
    def local(event,args):
        if event in ('socket.connect','socket.bind','socket.getaddrinfo','socket.sendto'):
            raise RuntimeError('network_not_available')
    sys.addaudithook(local)


def probe(parent,contract,expr,*,old_control=False):
    if expr is None:
        return dict(passed=False,reason='unfilled',groups=0,warnings=[])
    variables=contract['variables']
    positions,keywords=recheck.parse_call(expr,variables)
    if not old_control:
        routed=recheck.destinations(expr,variables,contract['params'])
        if routed is None or not set(routed)<=set(ALLOWED[parent].split()):
            return dict(passed=False,reason='outside_probe',groups=0,warnings=[])
    else:
        # Only the historical, known migration controls can take this path.
        check(expr==cases.TASKS[parent]['oldCall'] and parent in {'b-fastapi-encode','b-pydantic-dict',
              'sci-13','c01-change','sci-07','c05-change','b-rich-layout','sci-09'},'unknown_control')
    completed=0
    def invoke(trusted,**local):
        nonlocal completed
        check(set(local)==set(variables),'probe_input_drift')
        args=[local[name] for name in positions]
        kw={field:local[name] for field,name in keywords.items()}
        # The function and argument values are supplied by the reviewed probe.
        # No dynamic imports, attributes, constants or calls come from model text.
        result=trusted(*args,**kw)
        completed+=1
        return result
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter('always')
        with contextlib.redirect_stdout(io.StringIO()),contextlib.redirect_stderr(io.StringIO()):
            try:
                count=PROBES[parent](invoke)
                check(completed==count and 3<=count<=5,'incomplete_probe')
                reason='ok'
            except AssertionError:reason='behavior_mismatch'
            except (TypeError,ValueError,IndexError,AttributeError,KeyError,ArithmeticError) as ex:
                reason=type(ex).__name__
    categories=sorted({w.category.__name__ for w in caught})
    return dict(passed=reason=='ok',reason=reason,groups=completed,warnings=categories)

def controls(plan,materials,contracts):
    check(set(PROBES)==set(ALLOWED),'probe_roster')
    tests=[]
    for r in plan['cases']:
        key=r['id'];parent=r['parent']
        ctrl=probe(parent,contracts[key],materials[key]['target']['newCall'])
        check(ctrl['passed'],'reference_failed_'+parent)
        row=dict(id=key,distribution=r['distribution'],version=r['version'],reference=ctrl)
        if r['category']=='migration':
            row['historical']=probe(parent,contracts[key],cases.TASKS[parent]['oldCall'],old_control=True)
        tests.append(row)
    return tests

if __name__=='__main__':
    ap=argparse.ArgumentParser()
    for key in ['cache','scratch','out']:ap.add_argument('--'+key,type=Path,required=True)
    args=ap.parse_args()
    isolate(args.scratch)
    plan,materials,contracts=data(args.cache)
    check(plan==load(ORDER),'inputs')
    rows=controls(plan,materials,contracts)
    lab.put(args.out,rows)
    print('positive',sum(e['reference']['passed'] for e in rows),'groups',sum(e['reference']['groups'] for e in rows),
          'historical_control_failures',sum('historical' in e and not e['historical']['passed'] for e in rows))
