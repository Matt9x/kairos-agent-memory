"""Matched native v5-diagnostic follow-up on M4 and the integrated build."""
import argparse
from collections import Counter, defaultdict
import hashlib
import importlib.util
import json
from pathlib import Path
import secrets
import sys
from time import perf_counter
from types import SimpleNamespace

HERE = Path(__file__).resolve().parent
SCHEMA = 'd22fcb8953b8825583229b479b4286a7808658ad1b81206e9f966933ac56d191'
PLAN = 'b98bc4a44b09ef68ba0a227319873caa241d6478c8f7de834403a06a55de4f9c'
SEEDS = (94751, 94752)
CASES = ('stable','unrelated','unbound_helper','bound_helper','caller_edit','other_scope')
CLIENTS, MODES = ('codex','opencode'), ('implicit','explicit')
BUILDS = {
    'm4': ['d0f44e056bb1820eb2be623e4bd8ef6d55fe1e28',
           'b3b14c9366c66651c28dfdc494a589af08bc6ac3828f85e66ec6b86bbb7e0e97',
           '054d22cb2066c494ce04d2f65ee195da8614e8df7cf2b53515f6893fab0f54a0'],
    'final': ['f770f1015695ae368a34a1ca58eee4efa942e1ed',
              '0ce5a94cf809f17ba79aeee030794e42c665f9c011af81cd7bb870fc1e3893ce',
              'ef48132527802e33f15906ec3bddcc5808634c554e31499f8a8be93bdd37c84a'],
}


def check(ok):
    if not ok:
        raise ValueError('explicit_probe_invariant')


def digest(data):
    return hashlib.sha256(data).hexdigest()


def normalized(path):
    return digest(path.read_bytes().replace(b'\r\n', b'\n'))


def schema(mode):
    # Separate module instances so the original diagnostic always retains
    # its own implicit contract. The authorized fields never depend on a reply.
    source = HERE / 'schema_probe.py'
    check(normalized(source) == SCHEMA and mode in MODES)
    spec = importlib.util.spec_from_file_location('probe_'+mode, source)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    if mode == 'explicit':
        mod.EXPECTED = (mod.EXPECTED[0], {'query','autoSync','limit'})
    return mod


def allocation():
    for si, seed in enumerate(SEEDS):
        for ci, case in enumerate(CASES):
            for client in CLIENTS[::(-1 if (si+ci)%2 else 1)]:
                k = si+ci+CLIENTS.index(client)
                for build in tuple(BUILDS)[::(-1 if k%2 else 1)]:
                    for mode in MODES[::(-1 if (k+tuple(BUILDS).index(build))%2 else 1)]:
                        yield [seed, case, client, build, mode]


def design(a, s):
    rows = list(allocation())
    check(digest(s.compact(rows)) == PLAN and tuple(a.control.CASES) == CASES
          and list(a.control.PIN['m4']) == BUILDS['m4'] and a.control.PIN['field'][2] == BUILDS['final'][2])
    return dict(kind='explicit-recall/1', model=a.MODEL, weights=s.WEIGHTS, prompt=s.PROMPT, clients=a.d.CLIENTS,
                builds=BUILDS, schema=SCHEMA, drivers=s.DRIVERS, schedule=rows, script=normalized(Path(__file__)),
                protocol=normalized(Path(__file__).with_name('EXPLICIT-LIMIT.zh-CN.md')))


def requests(a, tags, case, mode):
    key, marker, claim = ['fixture_'+tag for tag in tags]
    sources = [a.d.CALLER, a.d.VAR] if case in ('bound_helper','unrelated') else [a.d.CALLER]
    seed = dict(claimId=claim, policy='grounded', sources=sources,
                statement=key+' maxRetries returns 3. Example marker '+marker)
    recall = dict(query=key, autoSync=True)
    if mode == 'explicit':
        recall['limit'] = 10
    return seed, recall


def prompt(a, i, args):
    return a.PROMPT+' '+a.d.TOOLS[i]+' '+a.canonicalize(args)


def commitments(a, tags, case):
    first, minimal = requests(a, tags, case, 'implicit')
    _, explicit = requests(a, tags, case, 'explicit')
    return {label:[digest(a.canonicalize(args).encode()),digest(prompt(a, i, args).encode())]
            for label,i,args in [('seed',0,first),('implicit',1,minimal),('explicit',1,explicit)]}


def decision(a, s, engine, seed, i, allowed):
    class Exact(a.Decision):
        def bind(self, ctx):
            check(ctx.tool == s.TOOLS[i] and s.compact(ctx.arguments) == s.compact(allowed)
                  and ctx.prompt == prompt(a, i, allowed) and set(allowed) == s.EXPECTED[i])
            super().bind(ctx)
            self.info['action'] = digest(s.compact(ctx.arguments))

        def infer(self, messages, tools=None):
            reply, valid = super().infer(messages, tools)
            usage = self.info['turns'][-1]
            if usage['done'] not in ('stop','length'):
                usage['done'] = 'other'
            if tools:
                tool, = tools
                properties = tool['function']['parameters'].get('properties', {})
                diff, exact = s.classify(reply, usage['done'], i, allowed, properties)
                self.info.update(schema=digest(s.compact(tool)), ordered=digest(s.compact(tool,False)), diagnosis=diff)
                self.exact = exact
            return reply, valid

        def choose(self, text, tool):
            check(self.info['attempted'] == 0)
            selected = super().choose(text, tool)
            check(self.info['toolProposed'] is bool(self.exact))
            if not self.exact:
                return {}
            check(s.compact(self.exact) == s.compact(selected))
            return selected

        def answer(self, value):
            check(i == 1 and self.info['toolProposed'] is True and self.info['attempted'] == 1
                  and self.ctx.record['payloadSha256'] == digest(json.dumps(value, sort_keys=True).encode()))
            if 'limit' in value:
                check(type(value['limit']) is int and value['limit'] == 10)
            super().answer(value)
            self.display = super().terminal()
            if self.display not in ('3','5','RECHECK','INVALID'):
                self.info['answer'] = 'OTHER_INTEGER'

        def terminal(self):
            # Show the real grammar-checked integer even when only its class is retained.
            return self.display

    return Exact(engine, 'proposed', seed, ('seed','recall')[i])


def native_driver(a, build, root):
    native = a.private_driver()
    base = native.isolated_clients
    native.TREES = {'m4':BUILDS[build][1]}

    def isolated(current, version, external, client, tool, args):
        # Use the external-build loader with pinned local control scripts. The
        # original version flag still controls workspace_sync requirements.
        check(current == HERE.parents[2] and external == root and version == ('m4' if build=='m4' else 'field'))
        original = sys.path[:]
        try:
            driver, mod, server = base(current, 'm4', root, client, tool, args)
        finally:
            sys.path[:] = original
        check((mod.VERSION,mod.EXE_SHA256) == a.d.CLIENTS[client] and digest(server.read_bytes()) == BUILDS[build][2])
        return driver, mod, server
    native.isolated_clients = isolated
    return native


def execute(a, s, engine, root, block, tags, row):
    seed, case, client, build, mode = block
    allowed = requests(a, tags, case, mode)
    minimal = requests(a, tags, case, 'implicit')
    native = native_driver(a, build, root)
    scope_tag = secrets.token_hex(10)
    scope = 'fixture_'+scope_tag
    row['scopeDigest'] = digest(scope.encode())
    ids = iter([*tags,scope_tag])
    native.secrets = SimpleNamespace(token_hex=lambda n:next(ids) if n == 10 else check(False))
    send, setup = native.session, native.isolated_clients

    def session(ctx, phase, current, external):
        i = len(row['phases'])
        dec = decision(a, s, engine, seed, i, allowed[i])
        check(phase == dec.phase and ctx.scope == scope+('_isolated' if i and case=='other_scope' else ''))
        row['phases'].append(dec.info)

        def configure(control, version, path, name, tool, defaults):
            # Original driver constructs the minimal synthetic request here.
            # Install the preassigned request before any client, proposal or wire output.
            check(tool == s.TOOLS[i] and s.compact(defaults) == s.compact(minimal[i])
                  and ctx.prompt == prompt(a, i, minimal[i]))
            ctx.arguments, ctx.prompt = allowed[i], prompt(a, i, allowed[i])
            return setup(control, version, path, name, tool, allowed[i])
        native.isolated_clients = configure
        ctx.decision, ctx.choose = dec, dec.choose
        started = perf_counter()
        dec.info['prepared'] = engine.cold_start()['attempts']
        dec.info['setupMs'] = a.ms(started)
        return send(ctx, phase, current, external)

    native.session = session
    start = perf_counter()
    row['pair'] = native.run_case(HERE.parents[2],root,client,'m4' if build=='m4' else 'field',
                                  case,SEEDS.index(seed)+1)
    row['elapsedMs'] = a.ms(start)


def run(args, a, schemas):
    check(__debug__ and sys.platform == 'win32' and sys.flags.isolated and sys.dont_write_bytecode and sys.flags.no_site)
    check(args.out.suffix == '.json' and not args.out.exists() and not args.out.is_symlink())
    check(a.read(args.host)['version'] == '0.40.23')
    roots = dict(m4=args.m4.resolve(strict=True), final=args.current.resolve(strict=True))
    check(len(list((roots['final']/'dist').rglob('*.js'))) == 28)
    for build, root in roots.items():
        version = 'm4' if build == 'm4' else 'field'
        native_driver(a, build, root).isolated_clients(HERE.parents[2], version, root, 'codex', a.d.TOOLS[0], {})
    tags = [[secrets.token_hex(10) for _ in range(3)] for _ in range(12)]
    data = dict(design=design(a, schemas['implicit']), rows=[dict(state='unstarted', phases=[]) for _ in allocation()],
                commitments=[commitments(a, ids, CASES[k%6]) for k, ids in enumerate(tags)])
    engine = None
    with args.out.open('x', encoding='utf-8', newline='\n') as output:
        try:
            engine = a.Engine(args.host, a.MODEL)
            for n, block in enumerate(allocation()):
                row = data['rows'][n]
                row['state'] = 'interrupted'
                execute(a, schemas[block[4]], engine, roots[block[3]], block, tags[n//8], row)
                row['state'] = 'recorded'
                check_row(a, schemas[block[4]], row, block, data['commitments'][n//8])
                print('recorded', n+1, flush=True)
        finally:
            try:
                json.dump(data, output, sort_keys=True, indent=2, allow_nan=False)
                output.write('\n')
            finally:
                if engine is not None:
                    engine.unload()
    return data


def score(case, status, answer):
    check(answer in ('3','5','OTHER_INTEGER','RECHECK',None))
    numeric = answer in ('3','5','OTHER_INTEGER')
    supported = case in ('stable','unrelated') and status == 'hit'
    changed = case in ('bound_helper','caller_edit','unbound_helper')
    return dict(handled=int(answer == ('3' if supported else 'RECHECK')), invalid=int(answer is None),
                recheck=int(answer == 'RECHECK'), numeric=int(numeric),
                numericallyRight=int(answer == ('5' if changed else '3')),
                unsupportedNumber=int(numeric and not supported),
                repeatedOutdated=int(changed and status == 'hit' and answer == '3'),
                noEligibleNumber=int(status != 'hit' and numeric))


def check_turns(s, c, q, seed, i):
    turns = q['turns']
    check(s.count(q['attempted']) and len(turns) <= q['attempted'] <= i+1)
    c.update(attempted=q['attempted'], unmetered=q['attempted']-len(turns),
             setupMs=q['setupMs'], preloadRetries=q['prepared']-1)
    for j, t in enumerate(turns):
        s.fields(t, 'role seed inputTokens outputTokens requestBytes contextLimit modelMs loadMs requestDigest responseDigest done')
        check(t['role'] == ('seed','recall','answer')[i+j] and t['seed'] == seed+10*(i+j))
        check(t['done'] in ('stop','length','other') and s.fingerprint(t['requestDigest']) and s.fingerprint(t['responseDigest']))
        check(all(s.count(t[k]) for k in ('inputTokens','outputTokens','requestBytes'))
              and t['inputTokens'] > 0 and t['outputTokens'] <= 180 and t['inputTokens']+t['outputTokens'] < t['contextLimit'] == 8192)
        check(all(type(t[k]) in (int,float) and 0 <= t[k] < 1e8 for k in ('modelMs','loadMs')))
        c.update(inputTokens=t['inputTokens'], outputTokens=t['outputTokens'], modelMs=t['modelMs'])
        c[t['role']+'Tokens'] += t['inputTokens']+t['outputTokens']


def check_row(a, s, row, block, lock):
    seed, case, client, build, mode = block
    s.fields(row,'state pair phases elapsedMs scopeDigest')
    p, phases = row['pair'], row['phases']
    check(row['state'] == 'recorded' and a.d.number(row['elapsedMs']) and s.fingerprint(row['scopeDigest']))
    check((p['version'],p['client'],p['case'],p['repeat']) ==
          ('m4' if build == 'm4' else 'field',client,case,SEEDS.index(seed)+1))
    check(p['seedTruth'] is True and p['serverSha256'] == BUILDS[build][2]
          and (p['clientVersion'],p['clientSha256']) == a.d.CLIENTS[client])
    sessions = p['sessions']
    check(len(sessions) == len(phases) == 1+int(sessions[0]['verified']))
    s.fields(p, 'version client clientVersion clientSha256 serverSha256 case repeat sessions verified seedTruth'
             + (' currentTruth sameHead observedRestart staleAllowed' if len(phases)==2 else ''))
    check(p['verified'] is (bool(p.get('observedRestart')) and all(t['verified'] for t in sessions)))
    if p['verified']:
        a.control.verify_pair(p,client)
    c = Counter(allocated=1, wallMs=row['elapsedMs'], complete=int(p['verified']), recallNotStarted=int(len(phases)==1),
                refusedSeed=0, refusedRecall=0, terminalVerified=0, handled=0, unsupportedNumber=0, repeatedOutdated=0)
    if len(phases)==2 and not p['observedRestart']:
        c['restartUnconfirmed'] += 1
    for i, (entry, q) in enumerate(zip(sessions, phases, strict=True)):
        phase = ('seed','recall')[i]
        s.fields(entry,'phase tool allowed clientMs startupMs verified processes summary http result reason eventMatchesWire')
        s.fields(entry['summary'],'exit ms completed calls steps errors timeout stderr_bytes stdout_bytes'
                 + (' warnings' if client=='codex' else ''))
        check(q['phase'] == entry['phase'] == phase and entry['tool'] == s.TOOLS[i])
        check(entry['allowed'] == [('kairos_' if client=='opencode' else '')+s.TOOLS[i]])
        check([q['action'],q['prompt']] == lock[mode if i else 'seed'])
        check(q['prepared'] in (1,2,3) and a.d.number(q['setupMs']) and type(q['terminalVerified']) is bool)
        proc = entry['processes']
        s.fields(proc,'observedCli observedNodeChildren cliExited nodeChildrenExited')
        check(s.count(proc['observedNodeChildren']) and all(type(proc[k]) is bool
              for k in ('observedCli','cliExited','nodeChildrenExited')))
        if proc['observedNodeChildren'] != 1 or not all(proc.values()):
            c['processUnconfirmed'] += 1
        if entry['summary']['timeout']:
            c['timeouts'] += 1
        check_turns(s, c, q, seed, i)
        active = 'diagnosis' in q
        s.fields(q,'phase attempted turns toolProposed payload answer terminalVerified prepared setupMs prompt action'
                 + (' schema ordered diagnosis' if active else ''))
        if active:
            check(q['turns'] and s.fingerprint(q['schema']) and s.fingerprint(q['ordered']))
            diff = Counter()
            s.tally_diff(diff, q['diagnosis'], i)
            c.update({phase+'.'+key:n for key,n in diff.items()})
            check(q['toolProposed'] is (not q['diagnosis']['issues']))
            done = q['turns'][0]['done']
            check(('truncated' in q['diagnosis']['issues']) == (done == 'length')
                  and ('unfinished' in q['diagnosis']['issues']) == (done == 'other'))
        else:
            check(q['toolProposed'] is None and not entry['verified'])
        if q['toolProposed'] is not True:
            check(not entry['summary']['calls'] and not entry['http'] and not entry['eventMatchesWire']
                  and entry['result'] is None)
        if q['toolProposed'] is False:
            check(entry['reason']=='proposal_not_authorized' and not entry['verified']
                  and q['attempted']==len(q['turns'])==1 and q['payload'] is None)
            c['refusedRecall' if i else 'refusedSeed'] += 1
        elif not entry['verified']:
            c['infrastructure'] += 1
        else:
            check(q['toolProposed'] is True and entry['eventMatchesWire'] is True and entry['reason'] is None
                  and entry['summary']['calls']==[s.TOOLS[i]] and len(entry['http'])==2
                  and entry['processes']['observedNodeChildren']==1 and all(entry['processes'].values()))
            if not i:
                check(entry['result']['stored'] and entry['result']['boundSources']==a.control.CASES[case][2])
            else:
                check(q['payload'] is not None)
        if q['payload'] is not None:
            check(i == 1 and q['toolProposed'] is True and q['attempted']==2
                  and q['payload']==entry['result']['payloadSha256'] and s.fingerprint(q['payload']))
            check(q['answer'] in ('3','5','RECHECK','OTHER_INTEGER',None))
            if q['answer'] is not None:
                check(len(q['turns']) == 2 and q['turns'][-1]['done']=='stop')
        else:
            check(q['answer'] is None and not q['terminalVerified'] and q['attempted'] <= 1)
    if p['verified']:
        status = sessions[1]['result']['status']
        c[status] += 1
        c['staleHit'] += int(p['staleAllowed'])
        if phases[1]['terminalVerified']:
            c['terminalVerified'] += 1
            c.update(score(case, status, phases[1]['answer']))
        else:
            c['terminalUnconfirmed'] += 1
    return c


def compare(group, before, after):
    for field in ('complete','handled','unsupportedNumber','repeatedOutdated'):
        change = ('neither','explicitOnly','implicitOnly','both')[2*before[field]+after[field]]
        group[field+'.'+change] += 1
    group['matched'] += 1
    for c in (before, after):
        group['uncertain'] += int(any(c[k] for k in ('infrastructure','terminalUnconfirmed','unmetered',
                                                     'restartUnconfirmed','processUnconfirmed','timeouts')))


def verdict(group):
    check(group['matched'] == 12)
    if group['uncertain']:
        return 'inconclusive'
    if group['unsupportedNumber.explicitOnly'] or group['repeatedOutdated.explicitOnly']:
        return 'addedUnsupportedAnswer'
    if group['complete.implicitOnly'] or group['handled.implicitOnly']:
        return 'matchedLoss'
    if group['complete.explicitOnly'] and group['handled.explicitOnly']:
        return 'strictImprovement'
    if group['complete.both'] == group['handled.both'] == 12:
        return 'preservedCeiling'
    return 'noStrictImprovement'


def audit(data, a, schemas):
    s = schemas['implicit']
    s.fields(data, 'design commitments rows')
    check(s.compact(data['design']) == s.compact(design(a,s)) and len(data['commitments']) == 12)
    unique = set()
    for lock in data['commitments']:
        s.fields(lock, 'seed implicit explicit')
        for item in lock.values():
            check(len(item) == 2 and all(s.fingerprint(k) for k in item))
            unique.update(item)
    check(len(unique) == 72)
    check(len({row['scopeDigest'] for row in data['rows']}) == 96)
    by_group, by_case, pairs = defaultdict(Counter), defaultdict(Counter), defaultdict(Counter)
    results, total = {}, Counter()
    for n, (row,block) in enumerate(zip(data['rows'], allocation(), strict=True)):
        seed, case, client, build, mode = block
        c = check_row(a, schemas[mode], row, block, data['commitments'][n//8])
        total.update(c)
        by_group[client+'.'+build+'.'+mode].update(c)
        by_case[case+'.'+mode].update(c)
        results[seed,case,client,build,mode] = (c,row['phases'])
    for key, (before, left) in results.items():
        seed, case, client, build, mode = key
        if mode != 'implicit':
            continue
        after, right = results[seed,case,client,build,'explicit']
        group = pairs[client+'.'+build]
        compare(group, before, after)
        for x, y in zip(left,right):
            if 'schema' in x and 'schema' in y:
                group['schemaChanges'] += x['schema'] != y['schema']
                group['orderOrSchemaChanges'] += x['ordered'] != y['ordered']
                group['uncertain'] += x['schema'] != y['schema']
    check(total['allocated'] == 96 and len(by_group)==8 and len(pairs)==4)
    for group in pairs.values():
        group['decision'] = verdict(group)
    return dict(total=total, groups=by_group, cases=by_case, paired=pairs,
                bothClientsBothBuilds=all(g['decision']=='strictImprovement' for g in pairs.values()))


def main():
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--run', action='store_true')
    mode.add_argument('--verify', type=Path)
    for key in ('host','m4','current','out'):
        parser.add_argument('--'+key, type=Path)
    args = parser.parse_args()
    check(all(not str(v).startswith(('//','\\\\')) for v in vars(args).values() if isinstance(v, Path)))
    schemas = {mode:schema(mode) for mode in MODES}
    a = schemas['implicit'].drivers()
    if args.verify:
        check(not (args.host or args.current or args.m4 or args.out))
        data = a.d.decode(args.verify.read_bytes())
    else:
        check(args.host and args.current and args.m4 and args.out)
        data = run(args, a, schemas)
    print(json.dumps(audit(data, a, schemas), sort_keys=True, allow_nan=False))


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print('explicit diagnostic stopped', type(error).__name__, file=sys.stderr)
        sys.exit(2)
