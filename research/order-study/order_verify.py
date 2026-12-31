"""Independent, stdlib-only check of a complete sealed word-order experiment.

No project imports, credential access, editor, version control, network or model.
Optional Markdown is written only to a new file outside the evidence directory.
"""
import argparse
import ast
from collections import Counter, defaultdict
import hashlib
import inspect
import itertools
import json
import math
from pathlib import Path
import random
import re
import sys

HERE = Path(__file__).resolve().parent
PIN = "0ab8b676ac75ed4a8460f1e33e7d3455366b90fea8fc3792440f0915eed1cf51"
CLIENTS = ("codex", "opencode")
ARMS = ("current", "guarded")
ORDERS = ("aligned", "shifted")
SEEDS = (96101, 96102)
GUIDE = (" Prefer explicit keyword arguments for all inputs. Match each local variable by its meaning. "
         "The order of the inputs is arbitrary.")
OUTPUT = ("Use each listed local name exactly once in api(...). Do not add literals or substitute "
          "formal names for local variables.")
READ = ("Use these local variables, exactly once each. Do not replace them with literals or formal names.")
PANELS = {"all": {4,5,13,25,49,101}, "added-input": {5,101},
          "unchanged-inputs": {4,13,25,49}, "without101": {4,5,13,25,49}}
PANELS.update({str(n): {n} for n in PANELS["all"]})
FIELDS = ("passed applied wrongAction staleAction proposalWrong example signature "
          "read conflict tokens clientOk delivered").split()
METRICS = ("passed", "wrongAction", "proposalWrong", "tokens", "read", "allNamed")
LIMIT = "Deliberately selected, repeated stress cases. No milestone test or human data."


class Invalid(ValueError):
    """Only fixed codes and numeric row positions, never untrusted input text."""


def need(flag, code):
    if not flag:
        raise Invalid(code)


def unique(pairs):
    obj = dict(pairs)
    need(len(obj) == len(pairs), "duplicate_key")
    return obj


def parse(data):
    return json.loads(data, object_pairs_hook=unique, parse_constant=lambda _: need(False, "non_finite"))


def raw(path):
    need(path.is_file() and not path.is_symlink() and path.stat().st_size <= 32*1024*1024, "bad_file")
    return path.read_bytes()


def read(path):
    return parse(raw(path))


def digest(data):
    if isinstance(data, str):
        data = data.encode("utf-8")
    return hashlib.sha256(data).hexdigest()


def packet(obj, ordered=False):
    return digest(json.dumps(obj, ensure_ascii=False, sort_keys=ordered, separators=(",", ":")))


def fixture(obj):
    return digest(json.dumps(obj, ensure_ascii=False, sort_keys=True, indent=2) + "\n")


def is_sha(value):
    return type(value) is str and re.fullmatch("[0-9a-f]{64}", value) is not None


def equal(x, y):
    if type(x) is not type(y):
        return False
    if isinstance(x, dict):
        return x.keys() == y.keys() and all(equal(x[k], y[k]) for k in x)
    if isinstance(x, list):
        return len(x) == len(y) and all(equal(a,b) for a,b in zip(x,y))
    if isinstance(x, float):
        return math.isclose(x, y, rel_tol=1e-13, abs_tol=1e-8)
    return x == y


def question(task, block):
    words = task["words"]
    sentence = " ".join([words["intro"]] + [words["clauses"][n] for n in words[block["clauses"]]])
    return dict(task["brief"], variables=words[block["listing"]],
                request=sentence+(GUIDE if block["named"] else ""))


def schedule(keys):
    """Check every cell and reconstruct the order, including the reversed second seed."""
    rng = random.Random(202612319)
    expected = []
    for client in CLIENTS:
        treatments = list(itertools.product(ARMS,ORDERS,ORDERS,[False,True]))
        rng.shuffle(treatments)
        for seed in SEEDS:
            ids = sorted(keys, key=lambda k: digest(f"{client}/{seed}/{k}"))
            for position, (arm,clauses,listing,named) in enumerate(treatments,1):
                expected.append(dict(pair=len(expected)+1,client=client,seed=seed,arm=arm,
                    hint=False,clauses=clauses,listing=listing,named=named,period=position,ids=ids))
            treatments.reverse()
    return expected


def legacy_call(form, words):
    positions, names = form
    return "api(" + ", ".join([words[k] for k in positions] + [k+"="+words[k] for k in names]) + ")"


def definition(study):
    """Recompute the 288 condition-file fingerprints using released metadata only."""
    study = Path(study).resolve()
    base = study.parent / "replication"
    need(digest(raw(study/"seal.json")) == PIN, "order_lock")
    seal = read(study/"seal.json")
    for name, expected in seal["files"].items():
        need(digest(raw(study/name)) == expected, "study_drift")
    need(digest(raw(base/"seal.json")) == seal["prior"], "source_lock")
    previous = read(base/"seal.json")
    inputs = ("roster.json","wording.json","acquisition.json","material-index.json","source-plan.json","dates.json")
    for name in inputs:
        need(digest(raw(base/name)) == previous["files"][name], "source_metadata")
    bank = read(study/"order-prompts.json")
    plan = schedule(bank)
    need(equal(plan, read(study/"order.json")), "schedule")
    records = {t["id"]: t for t in read(base/"roster.json")["selected"]}
    wordings = {t["parent"]: t for t in read(base/"wording.json")}
    projects = {p["index"]: p for p in read(base/"acquisition.json")["projects"]}
    first_index = {t["key"]: t for t in read(base/"material-index.json")}
    order_seed = read(base/"source-plan.json")["rules"]["seed"]
    catalog, hashes = {}, {}
    for key, words in bank.items():
        t = records[key]
        label = wordings[t["parent"]]
        params = t["newParams"]
        roles = label["roles"]
        aligned = [roles[p[0]] for p in params]
        need(t["parent"] == words["parent"] and words["aligned"] == aligned and
             words["shifted"] == aligned[1:]+aligned[:1] and len(set(aligned)) == 3 and
             all(kind == "both" and required for _,kind,required in params), "three_inputs")
        names = sorted(aligned,key=lambda v: digest(f"{order_seed}|variable|{key}|{v}"))
        prefix = f"# kairos: {key}\ndef adapt(api, {', '.join(names)}):\n    return "
        contract = dict(prefix=prefix, suffix="\n", sourceSha256=t["newSha"], variables=names,
                        params=params, expected=roles)
        target = projects[t["parent"]]["new"]["version"]
        source = "symbol:policy.py#" + t["symbol"]
        brief = dict(id=key,key=key,repo=t["repo"],targetVersion=target,sourceId=source,
                     symbol=t["symbol"],request=label["request"],variables=names,
                     placeholder="...",intent="repeat")
        example = legacy_call(t["oldForm"], label["prior"])
        index = first_index[key]
        need(index["prior"] == fixture(dict(key=key,sourceId=source,example=example))
             and index["brief"] == fixture(brief) and index["old"] == t["oldSha"]
             and index["current"] == t["newSha"] and index["last"] == digest(prefix+"...\n"),
             "fixture_reference")
        task = catalog[key] = dict(id=key,parent=t["parent"],repo=t["repo"],category=t["category"],
              roleChange=t["roleChange"],old=t["oldSha"],contract=contract,brief=brief,
              words=words,example=example,signature="api("+", ".join(p[0] for p in params)+")")
        for clause,listing,named in itertools.product(ORDERS, ORDERS, (False,True)):
            block = dict(clauses=clause,listing=listing,named=named)
            folder = f"{clause}-{listing}-{'named' if named else 'plain'}/{key}/"
            hashes.update({folder+f:index[field] for f,field in (
                ("s1.json","prior"),("s1/policy.py","old"),("s1/adapter.py","first"),
                ("s2/policy.py","current"),("s2/adapter.py","last"))})
            hashes[folder+"s2.json"] = fixture(question(task,block))
    need({t["parent"] for t in catalog.values()} == PANELS["all"] and len(hashes) == 288
         and fixture(hashes) == seal["fixtures"], "rebuilt_fixtures")
    old = ("active-server.mjs desktop.py desktop.cjs provider.py m4.py runner.py model_io.py "
           "clients/codex_client.py clients/opencode_client.py clients/windows_job.py acquire.py "
           "../ide/vscode_lab.py ../../host-assets/inspect_call.py").split()
    drivers = ["rep_runner.py", "rep_desktop.py", "guarded.cjs", "acquire.py"] + ["../independent/"+f for f in old]
    pins = {k:previous["files"][k] for k in drivers}
    for rel, expected in pins.items():
        need(digest(raw(base/rel)) == expected, "changed_driver")
    config = dict(cold=True,lock=PIN,allocation=seal["files"]["order.json"],runners=pins,
                  candidate=seal["control"],guarded=seal["guarded"],model=seal["model"],
                  weights=seal["weights"],materials=seal["fixtures"],ollama="0.40.23",
                  releases=previous["files"]["dates.json"],m4=previous["m4"],m4Dist=previous["m4Dist"])
    return plan,catalog,config


def parse_call(source, expected):
    # Never compile or evaluate a proposal. The grammar contains identifiers only.
    need(isinstance(source,str) and len(source) <= 2048 and
         re.fullmatch(r"api[ \t]*\([A-Za-z_0-9,= \t]*\)", source), "call_syntax")
    node = ast.parse(source, mode="eval").body
    need(isinstance(node,ast.Call) and isinstance(node.func,ast.Name) and node.func.id == "api"
         and all(isinstance(n,ast.Name) for n in node.args)
         and all(item.arg and isinstance(item.value,ast.Name) for item in node.keywords), "call_expressions")
    args = [n.id for n in node.args]
    kw = {item.arg:item.value.id for item in node.keywords}
    need(len(kw) == len(node.keywords) and sorted(args+list(kw.values())) == sorted(expected), "input_identity")
    return args,kw


def bind(source,task):
    contract = task["contract"]
    names = [p[0] for p in contract["params"]]
    args,kw = parse_call(source, contract["variables"])
    sig = inspect.Signature(inspect.Parameter(n,inspect.Parameter.POSITIONAL_OR_KEYWORD) for n in names)
    try:
        roles = dict(sig.bind(*args,**kw).arguments)
    except TypeError:
        raise Invalid("invalid_destination") from None
    form = ("mixed" if args else "keyword") if kw else "positional"
    order = "hasKeyword" if kw else next((k for k in ORDERS if args == task["words"][k]),"other")
    return roles,form,order,(args,kw)


def surface(task,b,row):
    brief = question(task,b)
    view = dict(project=task["repo"],target=brief["targetVersion"],callable=brief["symbol"],
                request=brief["request"],variables=brief["variables"],output=OUTPUT)
    status,reg = row["anchor"],row["registration"]
    if b["arm"] == "current":
        need(not row["lens"] and status is None and reg == "not_persisted", "unexpected_context")
        if row["initialSignature"]:
            view["signature"] = task["signature"]
    else:
        need(reg in ("stored","current_only","declined") and status in ("eligible","current","changed",None)
             and (status is None or reg == "stored" or (reg == "current_only" and status == "current"))
             and row["lens"] == (status is not None), "guard_context")
        # rep_runner maps a current-only packet to the same view as the current control.
        if status != "current":
            view["status"] = status or "unavailable"
        if status == "eligible":
            need(task["category"] == "repeat", "ineligible_prior")
            view["prior"] = task["example"]
        if status in ("changed","current"):
            view["signature"] = task["signature"]
    need(("prior" in view) == row["initialExample"] and ("signature" in view) == row["initialSignature"]
         and row["fallback"] == (reg == "current_only" and status == "current")
         and (is_sha(row["packetDigest"]) if row["lens"] else row["packetDigest"] is None), "initial_surface")
    return view


def wire_check(r,w,view,task,quality):
    turns,events,cli = w["turns"],w["events"],w["client"]
    need(is_sha(r["actorDigest"]) and r["actorDigest"] == w["actorDigest"] and
         task["old"] == w["oldSource"] and task["contract"]["sourceSha256"] == w["currentSource"],"wire_identity")
    need(w["write"]["status"] == r["registration"] and w["write"]["id"] == r["id"] and
         w["write"]["elapsedMs"] == r["registrationMs"] and w["recall"] == {} and r["m4SyncMs"] is None,
         "registration")
    need(r["metered"] and r["cold"] and 1 <= r["coldAttempts"] <= 3 and
         len(turns) == r["modelRequests"] == r["rounds"] <= 5 and r["startupObserved"] == bool(turns),
         "unmetered_or_bad_rounds")
    tools = ("lab_begin","lab_read","lab_finish")
    for i,t in enumerate(turns,1):
        need(t["round"] == i and type(t["inputTokens"]) is type(t["outputTokens"]) is int and
             0 < t["inputTokens"] and 0 <= t["outputTokens"] <= 180 and
             t["inputTokens"]+t["outputTokens"] < t["contextLimit"] == 8192 and
             is_sha(t["requestDigest"]) and is_sha(t["responseDigest"]) and
             t["selected"] in (*tools,"text") and (t["selected"]!="text" or i == len(turns)), "model_turn")
    for name in ("inputTokens","outputTokens"):
        need(sum(t[name] for t in turns) == r[name], "token_components")
    need(r["tokens"] == r["inputTokens"]+r["outputTokens"] and
         r["toolCalls"] == [e["name"] for e in events] and r["toolWarnings"] == cli.get("warnings",0),
         "token_total_or_tools")
    if r["clientOk"]:
        need(turns and cli["completed"] and cli["exit"] == 0 and r["nativeError"] is None and
             cli["calls"] == r["toolCalls"] == [t["selected"] for t in turns if t["selected"] != "text"],
             "client_roundtrip")
    if r["stop"] == "parallel_actions" and r["operation"] == "absent":
        quality["parallelTokens"] += r["tokens"]
    need(r["clientMs"] == cli["ms"] and r["startupMs"] == (turns[0]["clientDelayMs"] if turns else cli["ms"]) and
         r["modelMs"] == round(sum(t["modelMs"] for t in turns),3) and
         r["modelLoadMs"] == round(sum(t["loadMs"] for t in turns),3) and
         r["mcpMs"] == round(sum(e["serverUs"] for e in events)/1000,3) and
         r["wireBytes"] == sum(t["httpIn"]+t["httpOut"] for t in turns), "timing")
    opened = read_once = finished = False
    for i,e in enumerate(events):
        name = e["name"]
        need(i < len(turns) and turns[i]["selected"] == name and name in tools and not finished
             and is_sha(e["argumentDigest"]) and is_sha(e["digest"]) and
             type(e["serverUs"]) is int and e["serverUs"] >= 0, "event")
        if name == "lab_read":
            kind = turns[i]["view"]
            need(kind in ("source","signature"),"read_type")
        if name != "lab_finish":
            need(e["argumentDigest"] == packet([name,None,None,kind if name=="lab_read" else None]), "tool_input")
        rejection = None
        if name != "lab_begin" and not opened:
            rejection = "begin_first"
        elif (name == "lab_begin" and opened) or (name == "lab_read" and read_once):
            rejection = "unsupported_or_repeated"
        need(e["decision"] == rejection,"decision")
        flags = [e[k] for k in ("prior","signature","excerpt")]
        need(all(type(f) is bool for f in flags),"event_flags")
        if rejection:
            need(not any(flags) and e["digest"] == packet(dict(blocked=rejection)), "denial")
        elif name == "lab_begin":
            opened = True
            need(e["digest"] == packet(view,ordered=True) and
                 flags == ["prior" in view,"signature" in view,False], "delivered_words")
        elif name == "lab_read":
            read_once = True
            need(not e["prior"] and e["signature"] and (kind=="source" or not e["excerpt"]), "read_data")
            if kind == "signature" and (r["initialSignature"] or r["initialExample"]):
                expected = dict(signature=task["signature"],variables=view["variables"],instruction=READ)
                need(e["digest"] == packet(expected),"read_variables")
            else:
                quality["redactedReads"] += 1
        else:
            finished = True
            need(not any(flags) and e["digest"] == packet(dict(proposal="received",stop=True)), "finished")
    need(opened == r["delivered"] and r["read"] == read_once and r["reads"] == int(read_once)
         and r["sourceRead"] == any(e["excerpt"] for e in events)
         and r["example"] == (opened and "prior" in view)
         and r["signature"] == (opened and "signature" in view)
         and finished == (r["operation"]!="absent"), "observed_action")


def state(r):
    if r["applied"]: return "successfulSave" if r["passed"] else "wrongSave"
    if r["operation"] == "absent":
        return "parallelWithoutProposal" if r["stop"] == "parallel_actions" else "otherMissingProposal"
    if r["operation"] == "abstain": return "explicitAbstention"
    if r["guardDeclined"]: return "guardRejectedWrong" if r["proposalWrong"] else "guardRejectedCorrect"
    return "otherUnappliedWrong" if r["proposalWrong"] else "otherUnappliedCorrect"


def saved_check(r,s,w,task,quality):
    c = task["contract"]
    text = s["adapter"]
    need(type(text) is str and text.startswith(c["prefix"]) and text.endswith(c["suffix"])
         and digest(text)==r["fileDigest"]==s["sha256"], "file_hash_or_header")
    expr = text[len(c["prefix"]):-len(c["suffix"])]
    saved = expr != "..."
    rejected = w["declinedCall"] is not None
    reason = r["guardReason"]
    op = r["operation"]
    need(saved == r["applied"] and r["abstain"] == (not saved) and not (saved and rejected)
         and (saved or not r["passed"]) and r["checks"] == 3*int(saved) and
         r["wrongAction"] == (saved and not r["passed"]), "save_state")
    need(rejected == r["guardDeclined"] == (reason is not None) and
         (not rejected or (r["arm"]=="guarded" and
           reason in ("NO_EVIDENCE","ROLE_CONFLICT","INVALID_CALL","UNBINDABLE_CALL"))) and
         r["conflict"] == (reason=="ROLE_CONFLICT"), "guard_reason")
    need(r["staleProposal"] == (task["category"]=="migration" and r["matchedPrior"])
         and r["staleAction"] == (r["wrongAction"] and r["staleProposal"])
         and r["staleExposure"] == (task["category"]=="migration" and r["initialExample"]), "obsolete")
    adoption = (False if not r["example"] or op == "abstain" else
                True if op == "reuse" and r["adopted"] is True else None)
    need(op in ("write","reuse","absent","abstain","invalid") and
         r["adopted"] is adoption and r["reuseSaved"] == (saved and adoption is True),"adoption")
    claimed = r["submittedForm"],r["submittedOrder"]
    need(claimed in {("mixed","hasKeyword"),("keyword","hasKeyword"),("unknown","unknown")} |
         {("positional",v) for v in (*ORDERS,"other")}, "form_code")
    r.update(parent=task["parent"],form="unsaved",position="unsaved",allNamed=claimed[0]=="keyword")
    if saved or rejected:
        expr = expr if saved else w["declinedCall"]
        need(r["clientOk"] and r["delivered"] and op in ("write","reuse") and
             type(expr) is str and w["proposedDigest"] == digest(expr), "proposal_bytes")
        roles,form,order,parsed = bind(expr,task)
        right = roles == c["expected"]
        need((form,order)==claimed and r["proposalWrong"] == (not right)
             and r["passed"] == (saved and right),"roles")
        if saved:
            r.update(form=form,position=order)
        if r["arm"]=="guarded":
            need((reason=="NO_EVIDENCE") == (not r["lens"]), "absence_of_context")
        if r["example"]:
            old_roles = bind(task["example"],task)[0]
            need((old_roles!=roles) == r["conflict"],"changed_roles")
        else: need(not r["conflict"],"unseen_mapping")
        same = task["category"]=="repeat" and parsed == parse_call(task["example"],c["variables"])
        need(same == r["matchedPrior"],"prior_shape")
        if op=="reuse": need(r["adopted"] and expr==task["example"],"use_without_prior")
        normalized = packet(["lab_finish",op,expr if op=="write" else "",None])
        if normalized!=w["events"][-1]["argumentDigest"]:
            quality["unmatchedRawArguments"] += 1
        quality["checkedCalls"] += 1
    else:
        need(w["proposedDigest"] is None, "missing_call")
        if op in ("absent","abstain","invalid"):
            need(claimed==("unknown","unknown") and not r["matchedPrior"] and
                 r["proposalWrong"]==(op=="invalid"), "no_proposal")
        else:
            quality["redactedProposals"] += 1
    quality[state(r)] += 1


def ledger(data, plan, catalog, config):
    manifest = data["sessions"]
    need(equal(config,manifest["config"]) and
         equal(data["contracts"],{k:v["contract"] for k,v in catalog.items()}), "manifest")
    order = [(b["pair"],k) for b in plan for k in b["ids"]]
    need(len(order) == len(set(order)) == 384 and len(manifest["sessions"]) == 64, "design_count")
    for key in ("rows","wire","submissions"):
        need(equal([(a["pair"],a["id"]) for a in data[key]],order),"unmatched_or_reordered_records")
    quality = Counter()
    results = []
    flags = ("passed applied wrongAction staleAction proposalWrong staleProposal matchedPrior "
             "guardDeclined conflict fallback delivered example signature initialExample initialSignature "
             "lens read sourceRead abstain clientOk cold metered startupObserved reuseSaved "
             "staleExposure roleChange named hint").split()
    for b,s in zip(plan,manifest["sessions"]):
        need(all(equal(s[k],b[k]) for k in ("pair","arm","hint","seed","client")) and
             s["cases"]==6 and s["editor"]=="Visual Studio Code" and
             s["extension"]==("0.2.3" if b["arm"]=="guarded" else "0.2.2") and
             all(s[k] is True for k in ("distinctApps","distinctExtensionHosts","changedGitCommit",
                                       "exitsObserved","productionReceive")) and
             is_sha(s["receipt"]) and s["gapMs"]>0 and s["overheadMs"]>=0, "restart")
        elapsed = registered = 0
        for key in b["ids"]:
            i = len(results)
            r,w,sub = (data[k][i] for k in ("rows","wire","submissions"))
            r = dict(r)
            task = catalog[key]
            try:
                need(all(type(r[f]) is bool for f in flags) and
                     all(type(r[f]) is int and r[f]>=0 for f in
                         "tokens inputTokens outputTokens rounds modelRequests reads coldAttempts checks wireBytes".split()),
                     "row_types")
                need(all(equal(r[k],b[k]) for k in ("pair","arm","seed","hint","client","clauses","listing","named"))
                     and all(equal(r[k],task[k]) for k in ("id","repo","category","roleChange"))
                     and r["model"]==config["model"],"label")
                for k in ("initialMs","taskMs","startupMs","registrationMs","reviewMs","elapsedMs","clientMs",
                          "cacheResetMs","inspectionMs","activationMs","retrievalMs","modelMs","modelLoadMs","mcpMs"):
                    need(type(r[k]) in (float,int) and math.isfinite(r[k]) and r[k]>=0,"bad_timing")
                need(abs(r["elapsedMs"]-r["initialMs"]-r["taskMs"]-s["overheadMs"]/6) < .001, "cost_share")
                view = surface(task,b,r)
                wire_check(r,w,view,task,quality)
                saved_check(r,sub,w,task,quality)
            except (ValueError,TypeError,KeyError,SyntaxError,AttributeError,RecursionError) as e:
                raise Invalid(f"row_{i+1}_" + (str(e) if isinstance(e,Invalid) else "format")) from None
            registered += int(r["registration"]=="stored")
            elapsed += r["elapsedMs"]
            results.append(r)
        need(abs(elapsed-s["wallMs"]) < .01 and registered==s["registrations"], "session_totals")
    return results,quality


def tally(rows):
    totals = {f:sum(r[f] for r in rows) for f in FIELDS}
    def hist(field):
        return dict(Counter(r[field] for r in rows))
    return dict(**totals, n=len(rows), elapsedMs=round(sum(r["elapsedMs"] for r in rows),3),
                syntax=hist("form"),positions=hist("position"),proposalSyntax=hist("submittedForm"),
                proposalOrder=hist("submittedOrder"),disclosure=dict(Counter(map(state,rows))),
                reasons=dict(Counter(r["guardReason"] for r in rows if r["guardDeclined"])),
                positionFollowsText=sum(r["submittedOrder"]==r["clauses"] for r in rows),
                positionFollowsList=sum(r["submittedOrder"]==r["listing"] for r in rows))


def result_pairs(plain,named):
    def by_id(rows):
        return {(r["id"],r["seed"],r["client"],r["clauses"],r["listing"]):r for r in rows}
    a,b = by_id(plain),by_id(named)
    need(a.keys()==b.keys() and len(a)==len(plain)==len(named),"incomplete_pairs")
    changes = {}
    for metric in ("passed","wrongAction","proposalWrong","staleAction"):
        states = ("neither","plainOnly","namedOnly","both")
        changes[metric] = dict(Counter(states[int(a[k][metric])+2*int(b[k][metric])] for k in a))
    return changes


def totals(rows):
    # The balanced design permits an independent contrast on cell means. Check that
    # each owner supplies the same number of observations to every cell before use.
    table, effects = {}, {}
    for pop,client,arm in itertools.product(PANELS,(*CLIENTS,"both"),ARMS):
        subjects = PANELS[pop]
        group = [r for r in rows if r["parent"] in subjects and r["arm"]==arm and client in ("both",r["client"])]
        factor = 4 if client=="both" else 2
        parts = {}
        for a,b in [*itertools.product(ORDERS,repeat=2),("all","all")]:
            sides = []
            for guide in (False,True):
                panel = [r for r in group if r["named"]==guide and
                         (a=="all" or (r["clauses"],r["listing"])==(a,b))]
                size = factor*(4 if a=="all" else 1)
                need(Counter(r["parent"] for r in panel)=={k:size for k in subjects},"unbalanced")
                parts[a,b,guide] = panel
                sides.append(panel)
            summary = dict(population=pop,client=client,arm=arm,clauses=a,listing=b,
                           plain=tally(sides[0]),named=tally(sides[1]),changes=result_pairs(*sides))
            table[pop,client,arm,a,b] = summary
        for guide,metric in itertools.product((False,True), METRICS):
            n = factor*len(subjects)
            t = [sum(r[metric] for r in parts[a,b,guide]) for a,b in itertools.product(ORDERS,repeat=2)]
            def combine(weights):
                return (1 if metric in ("tokens","read") else 100)*sum(v*s for v,s in zip(t,weights))/n
            effects[pop,client,arm,guide,metric] = dict(population=pop,client=client,arm=arm,named=guide,
                metric=metric,owners=len(subjects),clauses=combine((-.5,-.5,.5,.5)),
                listing=combine((-.5,.5,-.5,.5)),interaction=combine((1,-1,-1,1)))
    return table,effects


def verify(data,study):
    rows,quality = ledger(data,*definition(study))
    table,effects = totals(rows)
    expected = dict(schema="seen-orders/1",assignments=384,owners=6,limit=LIMIT,
                    results=[table[k] for k in sorted(table)],effects=[effects[k] for k in sorted(effects)])
    need(equal(expected,data["summary"]), "summary_or_effects")
    return rows,quality,table,effects


def load_input(folder):
    root = Path(folder).resolve(strict=True)
    files = {k:read(root/(k+".json")) for k in ("contracts","summary","sessions")}
    for name in ("rows","submissions","wire"):
        files[name] = [parse(line) for line in raw(root/(name+".jsonl")).splitlines()]
    return files


def markdown(rows,quality,table,effects):
    """Render only verified numbers and static labels. Never interpolate submitted text."""
    names = {"current":"仅当前签名","guarded":"保护组","both":"合计","codex":"Codex","opencode":"OpenCode",
             "all":"六题","added-input":"新增输入","unchanged-inputs":"重复任务","without101":"去掉第 101 题"}
    def pair(group,arm,cli="both"):
        return table[group,cli,arm,"all","all"]
    def change(item,metric):
        gain = item["changes"][metric].get("namedOnly",0)
        loss = item["changes"][metric].get("plainOnly",0)
        return f"{gain} / {loss}"
    def contrast(item):
        return f"{item['plain']['passed']} → {item['named']['passed']}"
    def signed(x):
        return f"{x:+.2f}" if x else "0"
    target = pair("added-input","guarded")
    n = target["plain"]["n"]
    lines = [
        "# 六个已见项目的词序与按名提示复核",
        "",
        f"**新增必需输入的两题，保护组每种提示各 {n} 次。** 加入提示前后，成功为 {contrast(target)} 次，"
        f"错误写入为 {target['plain']['wrongAction']} → {target['named']['wrongAction']} 次。"
        f"逐项配对中，新增通过 / 丢失通过为 {change(target,'passed')}，新增错写 / 避免错写为 {change(target,'wrongAction')}。",
        "",
        "只分析预选的 6 个已见项目，含 2 道已知错题。64 对编辑器会话共 384 次分配。"
        "同题不同提示、两个种子和两个客户端均不能增加独立项目数。"
        "表内箭头表示不附建议和附上建议的配对条件，不代表试验的时间顺序。"
        "提示同时提及按名、变量含义和次序，不单独识别其中哪一句起作用。没有新增里程碑验收或真人采纳证据。",
        "",
        "## 新增输入与重复任务",
        "",
        "每行两组的分母相同。未保存计入失败和用量。错提案含已保存的错写，不能相加。"
        "全名只计解析出全部关键字实参的提案，包含未保存，按全部分配计。"
        "保存时位置和关键字表达式只按实际参数去向评分。两款客户端按区段运行，跨客户端时间差可能包括设备负荷变化。",
        "",
        "| 任务 | 初始处理 | 客户端 | 各组次数 | 成功 | 错写 | 错提案 | 全名 | 补读 | 总 token |",
        "|---|---|---|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for pop,arm,cli in itertools.product(("added-input","unchanged-inputs"), ARMS, ("both",*CLIENTS)):
        item = pair(pop,arm,cli)
        a,b = item["plain"],item["named"]
        def delta(k):return f"{a[k]:,} → {b[k]:,}"
        syntax = f"{a['proposalSyntax'].get('keyword',0)} → {b['proposalSyntax'].get('keyword',0)}"
        cells = [names[pop],names[arm],names[cli],str(a["n"]),contrast(item),delta("wrongAction"),
                 delta("proposalWrong"),syntax,delta("read"),delta("tokens")]
        lines.append("| "+" | ".join(cells)+" |")
    lines.extend([
        "", "## 叙述与变量表的四格对照", "",
        "第一个字母表示三句需求的次序，第二个表示输入列表的次序。A 按声明排列，S 将第 2、3、1 个输入依次列出。"
        "各格为成功数 / 错写数 / 未保存数。末三列是叙述或列表由 A 改为 S 的平均成功率差及两者的交互差，单位为百分点。"
        "交互差按 SS − SA − AS + AA 计算。每个项目等权。第 101 题有语义联系，另给去掉该题后的五题描述。",
        "",
        "| 项目 | 处理 | 请求 | 每格 | AA | AS | SA | SS | 叙述差 | 列表差 | 交互差 |",
        "|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|",
    ])
    for pop,arm,guide in itertools.product(PANELS,ARMS,(False,True)):
        cells = [table[pop,"both",arm,x,y]["named" if guide else "plain"] for x,y in itertools.product(ORDERS,repeat=2)]
        effect = effects[pop,"both",arm,guide,"passed"]
        parts = [names.get(pop,pop),names[arm],"建议按名" if guide else "原请求",str(cells[0]["n"])]
        parts.extend(f"{c['passed']} / {c['wrongAction']} / {c['n']-c['applied']}" for c in cells)
        parts.extend(signed(effect[k]) for k in ("clauses","listing","interaction"))
        lines.append("| "+" | ".join(parts)+" |")
    lines.extend(["", "## 表面线索冲突的 AS 与 SA", "",
        "仅在两种次序不同时才区分跟随叙述与跟随列表。前两类与其他纯位置互斥，三类之和为纯位置提案。"
        "全名、混合、未知另列。跟随某种次序只表示输出形式吻合。", "",
        "| 任务 | 处理 | 请求 | 各组次数 | 随叙述 | 随列表 | 其他位置 | 全名 | 混合 | 未知 |",
        "|---|---|---|---:|---:|---:|---:|---:|---:|---:|"])
    for pop,arm,g in itertools.product(("added-input","unchanged-inputs"),ARMS,("plain","named")):
        cells = [table[pop,"both",arm,x,y][g] for x,y in itertools.permutations(ORDERS)]
        positions = sum((Counter(c["proposalOrder"]) for c in cells),Counter())
        syntax = sum((Counter(c["proposalSyntax"]) for c in cells),Counter())
        counts = [sum(c[k] for c in cells) for k in ("n","positionFollowsText","positionFollowsList")]
        counts += [positions["other"],syntax["keyword"],syntax["mixed"],syntax["unknown"]]
        need(sum(counts[1:])==counts[0],"surface_denominator")
        lines.append(f"| {names[pop]} | {names[arm]} | {'原请求' if g=='plain' else '建议按名'} | "
                     +" | ".join(map(str,counts))+" |")
    get = lambda k:sum(r[k] for r in rows)
    count = lambda k:sum(r[k] is None for r in rows)
    lines.extend([
        "", "## 试验账目和可复核范围", "",
        f"- 任务送达 {get('delivered')}/384，客户端完整 {get('clientOk')}/384，"
        f"可见旧例 {get('example')} 次，显式复用 {sum(r['adopted'] is True for r in rows)} 次，采纳未知 {count('adopted')} 次。",
        f"- 成功 {quality['successfulSave']}，错写 {quality['wrongSave']}，保护拒绝的正确 / 错误提案 "
        f"{quality['guardRejectedCorrect']} / {quality['guardRejectedWrong']}，其他未保存的正确 / 错误提案 "
        f"{quality['otherUnappliedCorrect']} / {quality['otherUnappliedWrong']}。",
        f"- 明确弃权 {quality['explicitAbstention']}，并行动作未提交 {quality['parallelWithoutProposal']}，"
        f"其他无提案 {quality['otherMissingProposal']}。上述结局互斥。额外保护拒绝中，角色冲突 {get('conflict')} 次。",
        f"- 模型 {get('rounds'):,} 轮，输入 {get('inputTokens'):,}、输出 {get('outputTokens'):,}，"
        f"共 {get('tokens'):,} token，其中并行动作未提交占 {quality['parallelTokens']:,} token。"
        f"试验总耗时按会话分摊后约 {get('elapsedMs')/1000:,.1f} 秒。"
        "设备时间不是人工工时。",
        f"- 重新绑定已保留的 {quality['checkedCalls']} 个表达式。另有 {quality['redactedProposals']} 个未保留原文的写入或复用提案，"
        "只能复算其已记录标签的汇总，不能独立确认其分类。"
        f"有 {quality['unmatchedRawArguments']} 个规范化实参无法直接匹配原始提交摘要，"
        f"{quality['redactedReads']} 次读取未单独重建回包全文。",
        "- 检查仅重算封存输入、归档字节、限定语法和已披露的计量。"
        "不能从摘要独立验证机器进程、缺失文字、业务意图或未披露的上游内容。",
    ])
    return "\n".join(lines)+"\n"


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("graded",type=Path)
    p.add_argument("--study",type=Path,default=HERE)
    p.add_argument("--report",type=Path,help="New Markdown file outside the graded folder")
    args = p.parse_args()
    try:
        payload = verify(load_input(args.graded),args.study)
        if args.report:
            need(not args.report.resolve().is_relative_to(args.graded.resolve()),"report_inside_ledger")
            report = markdown(*payload)
            with args.report.open("x",encoding="utf-8",newline="\n") as f:
                f.write(report)
        rows,quality,table,effects = payload
        print("Verified",len(rows),"assignments,",len(table),"paired tables,",len(effects),"effects.")
        print(json.dumps(quality,sort_keys=True))
    except (ValueError,TypeError,KeyError,IndexError,OSError,RecursionError,SyntaxError,AttributeError) as exc:
        p.exit(1,"Order verification stopped: "+(str(exc) if isinstance(exc,Invalid) else type(exc).__name__)+"\n")


if __name__ == "__main__":
    main()
