"""Controlled v5 native proposal diagnostics. A rejected action is never repaired."""
import argparse
from collections import Counter, defaultdict
import hashlib
import json
from pathlib import Path
import re
import secrets
import sys
from time import perf_counter
from types import SimpleNamespace

HERE = Path(__file__).resolve().parent
V5 = ['3f07a9701457c1ff7529f7b14b2f6cb7410f59a6', '931c2b44079d4a17f5a125f9cfa14536c0810d16fb0af7c5538e9c9e3b944466']
SERVER = 'ef48132527802e33f15906ec3bddcc5808634c554e31499f8a8be93bdd37c84a'
MODEL = 'qwen3:4b-instruct-2507-q8_0'
WEIGHTS = 'aa7252f68dda4d25dfffa65b3760af6d2c3231a140c0060c78d444686d98a374'
PROMPT = '80690184e27e9f86f6f61037b756bf42b1a28c5c470b840de15f16448bd23939'
EXTRA = ' Copy exactly the provided keys and values. Do not add optional keys or defaults. Do not change types or values.'
DRIVERS = '4c90ddc0f0bd6321ba6975748be9a1930439ab2a1f745bff1246a909e08ce510'
SCHEDULE = '18039aceec75ee07cc381117d519dde02bab3c75cd7f76c99229a43a47f6074c'
SEEDS, CASES = (92731, 92732), ('stable', 'bound_helper', 'unbound_helper')
CLIENTS, MODES = ('codex', 'opencode'), ('base', 'keys')
TOOLS = ('memory_remember', 'memory_recall')
EXPECTED = (set('claimId statement policy sources'.split()), {'query', 'autoSync'})
KNOWN = (EXPECTED[0] | set('commandId confirmationPolicy validFrom validUntil'.split()), EXPECTED[1] | {'limit'})
KINDS = {bool:'boolean', int:'integer', float:'number', str:'string', type(None):'null', list:'array', dict:'object'}
ISSUES = set('truncated unfinished noCall badEnvelope multipleCalls wrongName nativeAlias nonObject encodedEquivalent extra missing type value'.split())


def check(ok):
    if not ok:
        raise ValueError('probe_invariant')


def compact(v, sort=True):
    return json.dumps(v, sort_keys=sort, allow_nan=False, ensure_ascii=False, separators=(',', ':')).encode()


def sha(b):
    return hashlib.sha256(b).hexdigest()


def text_bytes(p):
    return p.read_bytes().replace(b'\r\n', b'\n')


def allocation():
    for si, seed in enumerate(SEEDS):
        for ci, case in enumerate(CASES):
            for client in CLIENTS[::(-1 if (si+ci)%2 else 1)]:
                for mode in MODES[::(-1 if (si+ci+CLIENTS.index(client))%2 else 1)]:
                    yield [seed, case, client, mode]


def design():
    schedule = list(allocation())
    check(sha(compact(schedule)) == SCHEDULE)
    return dict(kind='native-schema-probe/1', v5=V5, server=SERVER, model=MODEL, weights=WEIGHTS,
                drivers=DRIVERS, schedule=schedule, base=PROMPT, suffix=sha(EXTRA.encode()),
                script=sha(text_bytes(Path(__file__))), plan=sha(text_bytes(HERE/'SCHEMA-PROBE.zh-CN.md')))


def classify(reply, done, i, arguments, properties):
    """Return the unchanged authorized projection or an empty rejection sentinel."""
    check(set(arguments) == EXPECTED[i])
    issues = []
    report = dict(issues=issues, extra={}, unknown={}, defaults=[], missing=[], types={}, changed=[])
    if done != 'stop':
        issues.append('truncated' if done == 'length' else 'unfinished')
    calls = reply.get('tool_calls') if type(reply) is dict else False
    if calls is None or calls == []:
        issues.append('noCall')
    elif type(calls) is not list:
        issues.append('badEnvelope')
    elif len(calls) != 1:
        issues.append('multipleCalls')
    elif type(calls[0]) is not dict or type(calls[0].get('function')) is not dict:
        issues.append('badEnvelope')
    else:
        fn = calls[0]['function']
        if fn.get('name') != TOOLS[i]:
            issues.append('nativeAlias' if fn.get('name') == 'kairos_'+TOOLS[i] else 'wrongName')
        args = fn.get('arguments')
        if type(args) is not dict:
            issues.append('nonObject')
            if type(args) is str:
                try:
                    if compact(json.loads(args)) == compact(arguments):
                        issues.append('encodedEquivalent')
                except (ValueError, RecursionError):
                    pass
        else:
            for key in sorted(args.keys() - arguments.keys()):
                kind = KINDS[type(args[key])]
                if key not in KNOWN[i]:
                    report['unknown'][kind] = report['unknown'].get(kind, 0) + 1
                else:
                    report['extra'][key] = kind
                    spec = properties.get(key, {})
                    if isinstance(spec, dict) and 'default' in spec and compact(args[key]) == compact(spec['default']):
                        report['defaults'].append(key)
            report['missing'] = sorted(arguments.keys() - args.keys())
            for key in sorted(arguments.keys() & args.keys()):
                if type(args[key]) != type(arguments[key]):
                    report['types'][key] = KINDS[type(args[key])]
                elif compact(args[key]) != compact(arguments[key]):
                    report['changed'].append(key)
            for code, value in [('extra', report['extra'] or report['unknown']), ('missing', report['missing']),
                                ('type', report['types']), ('value', report['changed'])]:
                if value:
                    issues.append(code)
            if not issues:
                proposal = dict(name=fn['name'], arguments=args)
                check(compact(proposal) == compact(dict(name=TOOLS[i], arguments=arguments)))
                return report, proposal
    return report, {}


class Proposal:
    def __init__(self, engine, seed, i):
        self.engine, self.seed, self.i = engine, seed + 10*i, i
        self.phase = ('seed', 'recall')[i]
        self.info = dict(phase=self.phase, seed=self.seed, attempted=False, payload=None, terminalVerified=False)

    def bind(self, ctx):
        self.ctx = ctx
        check(ctx.tool == TOOLS[self.i] and set(ctx.arguments) == EXPECTED[self.i])
        self.info.update(prompt=sha(ctx.prompt.encode()), action=sha(compact(ctx.arguments)))

    def choose(self, prompt, tool):
        f = tool['function']
        check(not self.info['attempted'] and prompt == self.ctx.prompt and f['name'] == self.ctx.tool)
        # Preserve the native tool object and ordering exactly as supplied by the driver.
        params = f['parameters']
        props = params.get('properties', {})
        names = set(props) & KNOWN[self.i]
        shape = dict(exposed=sorted(names), required=sorted(names.intersection(params.get('required') or [])),
                     defaults=sorted(k for k in names if isinstance(props[k], dict) and 'default' in props[k]),
                     unknownCount=len(props)-len(names))
        self.info.update(attempted=True, schema=sha(compact(tool)), ordered=sha(compact(tool, False)),
                         parameters=sha(compact(params)), description=sha(f['description'].encode()), shape=shape)
        reply, cost = self.engine.request([dict(role='user', content=prompt)], self.seed, tools=[tool])
        self.info['usage'] = {k:cost[k] for k in ('inputTokens','outputTokens','contextLimit','requestBytes','requestDigest','modelMs','loadMs')}
        differences, release = classify(reply, cost['done'], self.i, self.ctx.arguments, props)
        self.info['diagnosis'] = differences
        return release

    def answer(self, value):
        # No second inference, no answer scoring. Keep native receipt checks.
        self.info['payload'] = sha(json.dumps(value, sort_keys=True).encode())

    def terminal(self):
        return 'Done'


def drivers():
    paths = ['native-write/answer.py','native-write/displacement.py','native-write/native_write.py',
             'native-write/verify_native.py','clients/codex_client.py','clients/opencode_client.py',
             'clients/windows_job.py','direct/direct.py','direct/job_watch.py','acquire.py','model_io.py']
    check(sha(b''.join(k.encode()+b'\0'+text_bytes(HERE.parent/k)+b'\0' for k in paths)) == DRIVERS)
    sys.path.insert(0, str(HERE))
    import answer as a
    check(a.HERE == HERE and a.d.PINS['v5'] == V5 and a.MODEL == MODEL and a.MODELS[MODEL] == WEIGHTS
          and a.d.TOOLS == TOOLS and sha(a.PROMPT.encode()) == PROMPT)
    return a


def native_v5(a, build):
    native = a.private_driver()
    original = native.isolated_clients
    native.TREES = {'m4':V5[1]}

    def isolated(current, version, other, client, tool, arguments):
        # Only the legacy external-build slot points to v5. Keep field semantics
        # in run_case to require workspace_sync. Python control code stays local.
        check(current == HERE.parents[2] and version == 'field' and other == build)
        paths = sys.path[:]
        try:
            driver, mod, server = original(current, 'm4', build, client, tool, arguments)
        finally:
            sys.path[:] = paths
        check((mod.VERSION, mod.EXE_SHA256) == a.d.CLIENTS[client] and sha(server.read_bytes()) == SERVER)
        return driver, mod, server
    native.isolated_clients = isolated
    return native


def execute(a, engine, build, block, tags, row):
    seed, case, client, mode = block
    native = native_v5(a, build)
    native.PROMPT = a.PROMPT + (EXTRA if mode == 'keys' else '')
    tokens = iter([*tags, secrets.token_hex(10)])
    native.secrets = SimpleNamespace(token_hex=lambda n: next(tokens) if n == 10 else check(False))
    base = native.session

    def session(ctx, phase, current, external):
        i = len(row['phases'])
        dec = Proposal(engine, seed, i)
        check(phase == dec.phase)
        row['phases'].append(dec.info)
        start = perf_counter()
        dec.info.update(prepared=engine.cold_start()['attempts'], setupMs=a.ms(start))
        ctx.decision, ctx.choose = dec, dec.choose
        native_row, ids = base(ctx, phase, current, external)
        summary, proc = native_row['summary'], native_row['processes']
        check(native_row['allowed'] == [('kairos_' if client == 'opencode' else '')+TOOLS[i]]
              and native_row['tool'] == TOOLS[i] and summary['calls'] in ([], [TOOLS[i]]))
        refused = bool(dec.info.get('diagnosis', {}).get('issues'))
        if refused:
            check(native_row['reason'] == 'proposal_not_authorized' and not summary['calls']
                  and not native_row['result'] and not native_row['http'] and not native_row['verified'])
        status = ('verified' if native_row['verified'] else 'refused' if refused else
                  'timeout' if summary['timeout'] else 'failed')
        dec.info.update(state=status, calls=len(summary['calls']), replies=len(native_row['http']),
                        receipt=native_row['result'] is not None, event=native_row['eventMatchesWire'],
                        processes=proc, clientMs=native_row['clientMs'], startupMs=native_row['startupMs'])
        return native_row, ids

    native.session = session
    pair = native.run_case(HERE.parents[2], build, client, 'field', case, SEEDS.index(seed)+1)
    check(pair['serverSha256'] == SERVER and pair['client'] == client and pair['case'] == case)
    if pair['verified']:
        a.control.verify_pair(pair, client)
    row.update(state='complete' if pair['verified'] else 'incomplete', restart=pair.get('observedRestart'))


def run(args):
    check(__debug__ and sys.flags.isolated and sys.flags.no_site and sys.dont_write_bytecode and sys.platform == 'win32')
    check(not args.out.exists() and not args.out.is_symlink() and args.out.suffix == '.json')
    a = drivers()
    build = args.v5.resolve(strict=True)
    check(len(list((build/'dist').rglob('*.js'))) == 28 and a.read(args.host)['version'] == '0.40.23')
    native_v5(a, build).isolated_clients(HERE.parents[2], 'field', build, 'codex', TOOLS[0], {})
    data = dict(design=design(), rows=[dict(state='unstarted', phases=[]) for _ in allocation()])
    tags = {}
    engine = None
    with args.out.open('x', encoding='utf-8', newline='\n') as out:
        try:
            engine = a.Engine(args.host, MODEL)
            for i, block in enumerate(allocation()):
                key = tuple(block[:2])
                if key not in tags:
                    tags[key] = [secrets.token_hex(10) for _ in range(3)]
                row = data['rows'][i]
                row['state'] = 'interrupted'
                execute(a, engine, build, block, tags[key], row)
                print('pair', i+1, row['state'], flush=True)
        finally:
            try:
                json.dump(data, out, sort_keys=True, allow_nan=False, indent=2)
                out.write('\n')
            finally:
                if engine is not None:
                    engine.unload()
    return data


def fields(item, names):
    check(type(item) is dict and set(item) == set(names.split()))


def fingerprint(v):
    return type(v) is str and re.fullmatch('[a-f0-9]{64}', v)


def count(v):
    return type(v) is int and v >= 0


def tally_diff(c, x, i):
    fields(x, 'issues extra unknown defaults missing types changed')
    check(set(x['issues']) <= ISSUES and len(x['issues']) == len(set(x['issues'])))
    check(set(x['extra']) <= KNOWN[i] - EXPECTED[i] and set(x['defaults']) <= set(x['extra']))
    check(set(x['unknown']) <= set(KINDS.values()) and all(count(n) and n for n in x['unknown'].values()))
    check(set(x['types'].values()) | set(x['extra'].values()) <= set(KINDS.values()))
    diffs = list(x['types']) + x['missing'] + x['changed']
    check(set(diffs) <= EXPECTED[i] and len(diffs) == len(set(diffs)))
    for code, value in [('extra', x['extra'] or x['unknown']), ('missing', x['missing']),
                        ('type', x['types']), ('value', x['changed'])]:
        check((code in x['issues']) == bool(value))
    c.update('issue.' + k for k in x['issues'])
    for k in ('missing', 'changed', 'defaults'):
        c.update(k + '.' + name for name in x[k])
    for k in ('extra', 'types'):
        c.update(k + '.' + name + '.' + kind for name, kind in x[k].items())
    c.update({'unknown.'+kind:n for kind,n in x['unknown'].items()})
    c['onlyDeclaredDefaults'] += (x['issues'] == ['extra'] and not x['unknown']
                                  and set(x['defaults']) == set(x['extra']))
    c['exact'] += not x['issues']


def tally(c, q, i, seed):
    common = 'phase seed attempted payload terminalVerified prepared setupMs prompt action state calls replies receipt event processes clientMs startupMs'
    schema = ' schema ordered parameters description' if q['attempted'] else ''
    fields(q, common + schema + (' shape' if q['attempted'] else '') +
           (' usage' if 'usage' in q else '') + (' diagnosis' if 'diagnosis' in q else ''))
    check(q['phase'] == ('seed','recall')[i] and q['seed'] == seed + i*10 and q['prepared'] in (1,2,3))
    check(all(fingerprint(q[k]) for k in ('prompt action' + schema).split()))
    check(all(type(q[k]) is bool for k in ('attempted','terminalVerified','receipt','event')))
    check(all(type(q[k]) in (int,float) and 0 <= q[k] < 1e8 for k in ('setupMs','clientMs')))
    check(q['startupMs'] is None or 0 <= q['startupMs'] <= q['clientMs'])
    check(count(q['calls']) and q['calls'] <= 1 and count(q['replies']) and q['replies'] <= 2)
    proc = q['processes']
    fields(proc, 'observedCli observedNodeChildren cliExited nodeChildrenExited')
    check(count(proc['observedNodeChildren']) and all(type(proc[k]) is bool for k in ('observedCli','cliExited','nodeChildrenExited')))
    check(q['payload'] is None or i == 1 and q['receipt'] and fingerprint(q['payload']))
    status = q['state']
    check(status in ('verified','refused','timeout','failed'))
    c.update(started=1, attempted=int(q['attempted']), unmetered=int(q['attempted'] and 'usage' not in q))
    c[status] += 1
    if q['attempted']:
        shape = q['shape']
        fields(shape, 'exposed required defaults unknownCount')
        check(count(shape['unknownCount']) and set(shape['exposed']) <= KNOWN[i])
        for label in ('exposed','required','defaults'):
            names = shape[label]
            check(names == sorted(set(names)) and set(names) <= set(shape['exposed']))
            c.update('schema.'+label+'.'+k for k in names)
        c['unknownSchemaKeys'] += shape['unknownCount']
    if 'usage' in q:
        u = q['usage']
        fields(u,'inputTokens outputTokens contextLimit requestBytes requestDigest modelMs loadMs')
        check(q['attempted'] and fingerprint(u['requestDigest']) and u['contextLimit'] == 8192
              and all(count(u[k]) for k in ('inputTokens','outputTokens','requestBytes')) and u['inputTokens'] > 0
              and u['outputTokens'] <= 180 and u['inputTokens'] + u['outputTokens'] < 8192)
        check(all(type(u[k]) in (int,float) and 0 <= u[k] < 1e8 for k in ('modelMs','loadMs')))
        c.update(inputTokens=u['inputTokens'], outputTokens=u['outputTokens'])
    if 'diagnosis' in q:
        check('usage' in q and set(q['diagnosis']['defaults']) <= set(q['shape']['defaults']))
        tally_diff(c, q['diagnosis'], i)
        check((status == 'refused') == bool(q['diagnosis']['issues']))
    else:
        check(status in ('failed','timeout'))
    if status == 'refused':
        check(not (q['calls'] or q['replies'] or q['receipt'] or q['event'] or q['payload'] or q['terminalVerified']))
    if status == 'verified':
        check(q['calls'] == 1 and q['replies'] == 2 and q['receipt'] and q['event'] and q['attempted']
              and proc['observedNodeChildren'] == 1 and all(proc.values()) and bool(q['payload']) == bool(i))


def audit(data):
    fields(data, 'design rows')
    check(compact(data['design']) == compact(design()))
    groups, transitions, packaging = defaultdict(Counter), defaultdict(Counter), defaultdict(Counter)
    matched, questions, actions, outcomes = {}, {}, {}, {}
    for row, (seed, case, client, mode) in zip(data['rows'], allocation(), strict=True):
        fields(row, 'state phases restart')
        phases = row['phases']
        check(len(phases) == 1+int(phases[0]['state'] == 'verified'))
        check(type(row['restart']) is bool if len(phases) == 2 else row['restart'] is None)
        complete = row['restart'] is True and all(q['state']=='verified' for q in phases)
        check(row['state'] == ('complete' if complete else 'incomplete'))
        outcomes[seed,case,client,mode] = complete
        for i, phase in enumerate(('seed','recall')):
            c = groups[client+'.'+mode+'.'+phase]
            c['allocated'] += 1
            if i and row['restart'] is False:
                c['restartUnconfirmed'] += 1
            if i >= len(phases):
                c['notStarted'] += 1
                continue
            q = phases[i]
            tally(c, q, i, seed)
            check(actions.setdefault((seed,case,i),q['action']) == q['action'])
            check(questions.setdefault((seed,case,mode,i),q['prompt']) == q['prompt'])
            alternate = 'keys' if mode == 'base' else 'base'
            check(questions.get((seed,case,alternate,i)) != q['prompt'])
            if 'usage' in q:
                key = seed,case,mode,phase
                if key in matched:
                    other = matched[key]
                    dst = packaging[phase]
                    dst['matched'] += 1
                    for name in ('parameters','description','schema','ordered'):
                        dst[name+'Equal'] += q[name] == other[name]
                    dst['requestEqual'] += q['usage']['requestDigest'] == other['usage']['requestDigest']
                matched[key] = q
    for (seed,case,client,mode), base in outcomes.items():
        if mode == 'base':
            strict = outcomes[seed,case,client,'keys']
            transitions[client][('neither','keysOnly','baseOnly','both')[2*base+strict]] += 1
    return dict(allocated=24, complete=sum(outcomes.values()), byPhase=groups, paired=transitions, crossClient=packaging)


def main():
    p = argparse.ArgumentParser()
    which = p.add_mutually_exclusive_group(required=True)
    which.add_argument('--verify', type=Path)
    which.add_argument('--run', action='store_true')
    for name in ('out', 'host', 'v5'):
        p.add_argument('--'+name, type=Path)
    args = p.parse_args()
    check(all(not str(v).startswith(('//','\\\\')) for v in vars(args).values() if isinstance(v, Path)))
    if args.verify:
        check(not (args.host or args.v5 or args.out))
        data = json.loads(args.verify.read_bytes())
    else:
        check(args.out and args.host and args.v5)
        data = run(args)
    print(json.dumps(audit(data), sort_keys=True))


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print('schema probe stopped', type(error).__name__, file=sys.stderr)
        sys.exit(2)
