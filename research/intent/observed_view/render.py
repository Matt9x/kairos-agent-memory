"""Display retained observations from the stopped 16-owner intent study, offline.

This narrow view requires the incomplete-protocol receipt. It does not accept
a completed run, import the inference pipeline or write any statistical file.
"""
from __future__ import annotations

import argparse
import ast
import base64
from collections import defaultdict
import hashlib
import inspect
from itertools import product
import json
import keyword
from pathlib import Path
import re

HERE = Path(__file__).resolve().parent
ARMS = ("none", "date", "m4", "current", "guarded", "choice")
CLIENTS = ("codex", "opencode")
GOALS = ("keep", "swap")
SEEDS = (97101, 97102)
ACTIVE = ("guarded", "choice")
SIGNATURE = {"both": inspect.Parameter.POSITIONAL_OR_KEYWORD, "kw": inspect.Parameter.KEYWORD_ONLY}
COMMON = ("invalid_expression", "missing_inputs", "unbound")
STATES = ("ok", "binding_mismatch", "ROLE_CONFLICT", "no_action", "unknown_usage", *COMMON)
FLAGS = ("applied", "passed", "wrongAction", "proposalWrong", "clientOk", "delivered", "metered",
         "guardDeclined", "conflict", "example", "signature", "priorRolesProposed", "priorRolesSaved")


class Inconsistent(ValueError):
    """Use fixed codes. No source text or local paths in CLI errors."""


def require(value, code):
    if not value:
        raise Inconsistent(code)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def unique(items):
    obj = dict(items)
    require(len(obj) == len(items), "duplicate_json_key")
    return obj


def reject_constant(_):
    raise Inconsistent("nonfinite_number")


def parse(raw):
    return json.loads(raw, object_pairs_hook=unique, parse_constant=reject_constant)


def hashed(value):
    return isinstance(value, str) and bool(re.fullmatch("[a-f0-9]{64}", value))


def identifier(value):
    return (type(value) is str and value.isascii() and value.isidentifier() and len(value) <= 128
            and not keyword.iskeyword(value) and value != "__debug__")


def signatures(contracts):
    require(set(contracts) == set(GOALS), "goals")
    keep, swap = contracts["keep"], contracts["swap"]
    require(len(keep) == 16 and keep.keys() == swap.keys(), "subjects")
    table = {}
    for key, c in keep.items():
        names, other = c["variables"], swap[key]
        require(re.fullmatch("k[0-9a-f]{10}", key) and 2 <= len(names) == len(set(names)) <= 4
                and all(map(identifier, names)) and "api" not in names, "inputs")
        prefix = f"# kairos: {key}\ndef adapt(api, {', '.join(names)}):\n    return "
        require(c["prefix"] == prefix and c["suffix"] == "\n" and hashed(c["sourceSha256"])
                and c | {"expected": other["expected"]} == other, "wrapper")
        params = []
        for name, kind, required in c["params"]:
            require(identifier(name) and kind in SIGNATURE and type(required) is bool, "parameter")
            params.append(inspect.Parameter(name, SIGNATURE[kind],
                          default=inspect.Parameter.empty if required else None))
        sig = inspect.Signature(params)
        a, b = c["expected"], other["expected"]
        require(a.keys() == b.keys() and a.keys() <= sig.parameters.keys() and
                sorted(a.values()) == sorted(b.values()) == sorted(names)
                and sum(a[k] != b[k] for k in a) == 2, "goals_differ")
        table[key] = sig
    return table


def bind(code, names, sig):
    """Allow one api call with plain input names. Neither compile nor execute the call."""
    require(type(code) is str and len(code) <= 2048
            and re.fullmatch(r"api[ \t]*\([A-Za-z0-9_,= \t]*\)", code), "call_grammar")
    node = ast.parse(code, mode="eval").body
    require(isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "api"
            and all(isinstance(a, ast.Name) for a in node.args)
            and all(k.arg and isinstance(k.value, ast.Name) for k in node.keywords), "call_kind")
    pos = [a.id for a in node.args]
    kw = {k.arg:k.value.id for k in node.keywords}
    require(len(kw) == len(node.keywords) and sorted(pos + list(kw.values())) == sorted(names), "call_terms")
    return dict(sig.bind(*pos, **kw).arguments)


def expression(r, sub, wire, contracts, sig):
    key = r["id"]
    c = contracts[r["goal"]][key]
    adapter = sub["adapter"]
    require(type(adapter) is str and len(adapter) <= 8192 and adapter.startswith(c["prefix"])
            and adapter.endswith("\n") and sha(adapter.encode()) == sub["sha256"] == r["fileDigest"]
            and wire["currentSource"] == c["sourceSha256"], "saved_file")
    body = adapter[len(c["prefix"]):-1]
    applied, declined = r["applied"], r["guardDeclined"]
    require(applied == (body != "...") and declined == (wire["declinedCall"] is not None)
            and r["checks"] == 3 * int(applied) and not (applied and declined), "receipt")
    code = body if applied else wire["declinedCall"]
    if code is None:
        require(wire["proposedDigest"] is None and wire["finishCanonical"] is None
                and not r["priorRolesProposed"] and not r["priorRolesSaved"], "unretained")
        return None
    roles = bind(code, c["variables"], sig)
    old, wrong = roles == contracts["keep"][key]["expected"], roles != c["expected"]
    require(r["proposalWrong"] == wrong and r["passed"] == (applied and not wrong)
            and r["priorRolesProposed"] == old and r["priorRolesSaved"] == (old and applied)
            and declined == (r["arm"] in ACTIVE and r["example"] and not old), "binding")
    finish = json.dumps(["lab_finish", "write", code, None], separators=(",", ":")).encode()
    require(wire["proposedDigest"] == sha(code.encode()) and wire["finishCanonical"] is True
            and wire["events"][-1]["argumentDigest"] == sha(finish), "proposal")
    return code


def observed(r, wire):
    """Keep partial turns as such. Unknown never acquires a numeric total."""
    ok = r["metered"]
    events, turns = wire["events"], wire["turns"]
    sequence = ["lab_begin"] + ["lab_read"] * r["reads"] + ["lab_finish"] * int(r["operation"] == "write")
    require([e["name"] for e in events] == sequence and
            [t["selected"] for t in turns] == sequence + (["text"] if ok else []) and
            events[0]["prior"] is r["example"] and events[0]["signature"] is r["signature"], "events")
    require(all(type(r[k]) is int and 0 <= r[k] < 2**40 for k in
                ("rounds", "modelRequests", "tokens", "inputTokens", "outputTokens"))
            and 1 <= r["rounds"] == len(turns) <= 5 and r["clientOk"] is wire["client"]["completed"]
            and all(type(t[k]) is int for t in turns for k in ("inputTokens","outputTokens","round"))
            and all(t["round"] == i and 0 < t["inputTokens"] <= 8192 and 0 <= t["outputTokens"] <= 180
                    for i,t in enumerate(turns, 1))
            and r["tokens"] == r["inputTokens"] + r["outputTokens"]
            and all(r[k] == sum(t[k] for t in turns) for k in ("inputTokens","outputTokens")), "turn_usage")
    if ok:
        require(r["rounds"] == r["modelRequests"] and r["reason"] != "unknown_usage", "complete_usage")
    else:
        require(r["rounds"] == 1 and r["modelRequests"] == 2 and r["reason"] == "unknown_usage"
                and not r["clientOk"] and not r["applied"] and r["operation"] == "absent", "partial_usage")
    return [[t["inputTokens"], t["outputTokens"]] for t in turns] + ([] if ok else [None])


def record(r, sub, w, contracts, sig):
    arm, reason = r["arm"], r["reason"]
    require(all(type(r[k]) is bool for k in FLAGS) and reason in STATES
            and r["delivered"] and r["clientOk"] == (reason != "unknown_usage")
            and r["applied"] == (reason in ("ok","binding_mismatch"))
            and r["passed"] == (reason == "ok") and r["wrongAction"] == (reason == "binding_mismatch")
            and r["conflict"] == r["guardDeclined"] == (reason == "ROLE_CONFLICT")
            and r["guardReason"] == (reason if r["guardDeclined"] else None)
            and (reason not in COMMON or r["proposalWrong"])
            and type(r["reads"]) is int and r["reads"] in (0,1), "outcome")
    absent = reason in ("unknown_usage", "no_action")
    require(r["operation"] == ("absent" if absent else "write")
            and (not absent or not r["proposalWrong"])
            and (r["stop"] == "parallel_actions") == (reason == "no_action"), "operation")
    api = "auto" if arm == "guarded" else (
        ("repeat" if r["goal"] == "keep" else "adapt") if arm == "choice" else None)
    require(r["physicalArm"] == w["physicalArm"] == ("guarded" if arm in ACTIVE else arm)
            and r["requestedIntent"] == r["apiIntent"] == w["apiIntent"] == api
            and r["example"] == (r["anchor"] == "eligible")
            and (not r["example"] or arm in ACTIVE and api != "adapt")
            and r["signature"] == (arm == "current" or r["anchor"] == "current")
            and r["adopted"] is (None if r["example"] else False)
            and r["goal"] == w["goal"] and r["actorDigest"] == w["actorDigest"]
            and hashed(r["actorDigest"]), "evidence")
    turns = observed(r, w)
    code = expression(r, sub, w, contracts, sig)
    # A closed projection. Arbitrary status text, unverified calls and answer keys stay out.
    outcome = ("blockedWrong" if r["proposalWrong"] else "blockedCorrect") if r["guardDeclined"] else reason
    return dict(pair=r["pair"], status=outcome, clientOk=r["clientOk"], metered=r["metered"],
                turns=turns, api=api, signature=r["signature"], example=r["example"], reads=r["reads"],
                old=r["priorRolesSaved"], code=code, file=r["fileDigest"][:12])


def collect(folder):
    hashes = {}
    def load(name):
        file = folder / name
        require(not file.is_symlink() and file.is_file() and file.stat().st_size <= 64*1024*1024, "file")
        raw = file.read_bytes()
        hashes[name] = sha(raw)
        return [parse(line) for line in raw.splitlines()] if name.endswith(".jsonl") else parse(raw)

    issue = load("incomplete.json")
    require(issue["decision"] == "hold" and issue["reason"] == "unknown_usage"
            and issue["unmetered"] == 2, "stopped_run_required")
    contracts = load("contracts.json")
    catalog = signatures(contracts)
    host = load("sessions.json")
    config, sessions = host["config"], host["sessions"]
    require(config["version"] == "0.2.4" and all(hashed(config[k]) for k in ("lock","extension"))
            and len(sessions) == 192, "sessions")
    rows, subs, wires = [load(name + ".jsonl") for name in ("rows","submissions","wire")]
    require(len(rows) == len(subs) == len(wires) == 1536, "census")
    expected = set(product(CLIENTS, (False,True), SEEDS, GOALS, ARMS))
    cells = defaultdict(set)
    repos, cases, gaps = {}, {}, []
    n = 0
    for pair, b in enumerate(sessions, 1):
        require(b["pair"] == pair and len(set(b["ids"])) == len(b["ids"]) == b["cases"] == 8
                and b["editor"] == "Visual Studio Code" and b["extension"] == config["version"]
                and all(b[k] is True for k in ("distinctApps","distinctExtensionHosts","exitsObserved",
                                               "changedGitCommit","productionReceive")), "restart")
        for key in b["ids"]:
            r, sub, w = rows[n], subs[n], wires[n]
            n += 1
            require(key in catalog and all(t["id"] == key and type(t["pair"]) is int and t["pair"] == pair
                                           for t in (r,sub,w))
                    and type(r["hint"]) is bool and type(r["seed"]) is int
                    and all(r[k] == b[k] for k in ("client","hint","seed","goal","arm","physicalArm","requestedIntent")),
                    "join")
            client, hint, seed, goal, arm = (r[k] for k in ("client","hint","seed","goal","arm"))
            cell = (client,hint,seed,goal,arm)
            require(cell in expected and cell not in cells[key], "allocation")
            cells[key].add(cell)
            repo = r["repo"]
            require(re.fullmatch(r"[-\w.]{1,100}/[-\w.]{1,100}", repo, re.ASCII)
                    and repos.setdefault(key,repo) == repo, "public_identity")
            case = cases.setdefault((repo,client,hint,seed), dict(repo=repo,id=key,client=client,hint=hint,
                                                                  seed=seed,keep={},swap={}))
            case[goal][arm] = record(r, sub, w, contracts, catalog[key])
            if not r["metered"]:
                gaps.append((key,client,hint,seed,goal,arm))
    owners = {name.split("/",1)[0].casefold() for name in repos.values()}
    require(len(owners) == 16 and len(cases) == 128 and all(s == expected for s in cells.values()), "cells")
    require(len(gaps) == 2 and len({g[0] for g in gaps}) == 1
            and {g[1:] for g in gaps} == {("opencode",True,97101,"swap",a) for a in ("choice","current")}
            and issue["measuredTokens"] == sum(r["tokens"] for r in rows), "incomplete_receipt")
    return dict(hashes=hashes, lock=config["lock"], extension=config["extension"],
                cases=[cases[k] for k in sorted(cases)], synthetic=all(s.startswith("synthetic-only-") for s in owners))


def render(folder):
    data = json.dumps(collect(Path(folder)), ensure_ascii=True, allow_nan=False, separators=(",",":"))
    for ch in "<>&":
        data = data.replace(ch,"\\u%04x" % ord(ch))
    page = (HERE/"page.html.in").read_text(encoding="utf-8")
    script = (HERE/"viewer.js").read_text(encoding="utf-8")
    require("</script" not in script.lower(), "script")
    digest = base64.b64encode(hashlib.sha256(script.encode()).digest()).decode()
    for token,replacement in (("%%CSP%%",digest),("%%JS%%",script),("%%DATA%%",data)):
        require(page.count(token) == 1, "template")
        page = page.replace(token,replacement)
    return page.encode("utf-8")


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--input",type=Path,required=True)
    p.add_argument("--out",type=Path,required=True)
    args = p.parse_args()
    try:
        require(args.out.suffix.lower() == ".html" and not args.out.exists(), "new_html")
        result = render(args.input)
        with args.out.open("xb") as f:
            f.write(result)
    except Inconsistent as e:
        p.exit(2,"HOLD: " + str(e) + "\n")
    except Exception:
        p.exit(2,"HOLD: invalid observation files or unavailable output.\n")
    print("HOLD. Observation page SHA-256",sha(result))


if __name__ == "__main__":
    main()
