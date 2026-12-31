"""Read-only verification of the complete intent experiment. No model or editor.

The retained files establish consistency, not process identity or human intent.
Rejected free text, raw prompts, private database contents and source excerpts
are not reconstructed. A noncanonical lab_finish cannot be replayed verbatim.
"""
from __future__ import annotations

import argparse
from hashlib import sha256
import json
import math
from pathlib import Path
import re
import sys

HERE = Path(__file__).resolve().parent
IDENTITY = ("extension", "version", "model", "weights", "m4", "m4Dist", "drivers",
            "allocation", "materials", "releases")
VSIX = "151580f80cc487e6296571f971203f560c4063c5698a22c0bb44a562db1f1b5e"
FACTORS = ("pair", "client", "seed", "hint", "arm", "goal", "physicalArm", "requestedIntent")
ACTIVE = ("guarded", "choice")


class Mismatch(ValueError):
    """Only fixed diagnostic codes, not values from submissions or local paths."""


def need(ok, code):
    if not ok:
        raise Mismatch(code)


def fingerprint(value):
    return sha256(value).hexdigest()


def digest(value, sort=False):
    return fingerprint(json.dumps(value, ensure_ascii=False, separators=(",", ":"),
                                  allow_nan=False, sort_keys=sort).encode())


def valid_hash(value):
    return isinstance(value, str) and re.fullmatch("[0-9a-f]{64}", value)


def same(a, b):
    # A JSON boolean must not compare equal to 0 or 1.
    return digest(a, True) == digest(b, True)


def read(file, codec):
    return json.loads(file.read_bytes(), object_pairs_hook=codec._object, parse_constant=codec._constant)


def check_lock(source, lock, config, runner):
    need(config["lock"] == fingerprint((source / "seal.json").read_bytes()) and
         all(same(lock[k], config[k]) for k in IDENTITY), "execution_identity")
    need(config["cold"] is True and config["ollama"] == "0.40.23" and
         lock["version"] == "0.2.4" and lock["extension"] == VSIX and
         lock["model"] == runner.MODEL and lock["weights"] == runner.MODELS[runner.MODEL] and
         lock["m4"] == runner.m4.BASE_COMMIT and lock["m4Dist"] == runner.m4.DIST_SHA256, "locked_versions")
    for k, name in (("allocation", "order.json"), ("materials", "fixtures.json"), ("releases", "dates.json")):
        need(lock[k] == fingerprint((source / name).read_bytes()), "manifest_drift")
    need(type(lock["files"]) is dict and lock["files"], "missing_file_seal")
    for name, expected in lock["files"].items():
        path = (source / name).resolve(strict=True)
        need(not Path(name).is_absolute() and path.is_relative_to(source.parents[1]) and
             path.is_file() and fingerprint(path.read_bytes()) == expected, "sealed_file_changed")


def verify_full_plan(lock, order, runner):
    """A self-consistent subset or an edited recomputed seal is insufficient."""
    sys.path.insert(0, str(HERE))
    import prepare, design, intent_run
    from acquire import hfile, read as read_source
    need(prepare.HERE == intent_run.HERE == HERE, "study_identity")
    ids = prepare.check_identity()
    fixtures = read_source(HERE / "fixtures.json")
    need(set(ids) == set(fixtures) and design.validate(order, ids), "invalid_plan")
    need(lock["schema"] == "kairos-intent-lock/1" and
         same([lock["owners"], lock["pairs"], lock["assignments"]],
              [len(ids), len(order), sum(len(b["ids"]) for b in order)]) and
         len(order) == 192 and len(ids) == 16, "wrong_census")
    tools = {k:dict(version=v.VERSION,sha256=v.EXE_SHA256) for k,v in runner.provider.CLIENTS.items()}
    need(same(lock["tools"], tools) and same({k:lock[k] for k in IDENTITY}, intent_run.identity()),
         "tool_identity")
    need(same(lock["files"], {**prepare.package_members(), "smoke.json":hfile(HERE / "smoke.json")}),
         "wrong_sealed_members")
    need(prepare.smoke.api_driver is prepare.api_driver, "preflight_identity")
    prepare.check_smoke(read_source(HERE / "smoke.json"))


def contract(t, scene, parser):
    names = scene["brief"]["variables"]
    prefix, suffix = scene["last"].decode().split("...")
    prior = t["wording"]["prior"]
    roles = t["wording"]["roles"]
    old = scene["host"]["example"]
    need(t["category"] == "repeat" and t["roleChange"] is False and
         2 <= len(names) == len(set(names)) == len(roles) == len(prior) <= 4 and
         set(names) == set(prior.values()) == set(roles.values()), "variable_set")
    need(scene["first"].decode() == prefix + old + suffix and
         parser.destinations(old, names, t["oldParams"]) == prior and
         parser.destinations(old, names, t["newParams"]) == prior and
         parser.destinations(scene["target"], names, t["newParams"]) == roles, "reference_binding")
    return dict(prefix=prefix, suffix=suffix, variables=names, sourceSha256=t["newSha"],
                params=t["newParams"], expected=roles)


def check_contracts(catalog, scenes, contracts, parser):
    need(set(catalog) == set(contracts) == {"keep", "swap"}, "missing_goal")
    ids = set(catalog["keep"])
    for goal in ("keep", "swap"):
        need(ids == set(catalog[goal]) == set(contracts[goal]), "missing_contract")
        for key in ids:
            t = catalog[goal][key]
            need(t["id"] == key and same(contracts[goal][key], contract(t, scenes[goal][key], parser)),
                 "contract_mismatch")
    for key in ids:
        t, u = (catalog[g][key] for g in ("keep", "swap"))
        a, b = (scenes[g][key] for g in ("keep", "swap"))
        need(all(same(t[k], u[k]) for k in ("repo", "symbol", "oldSha", "newSha", "oldParams", "newParams")) and
             a["first"] == b["first"] and a["last"] == b["last"] and a["host"] == b["host"] and
             a["brief"]["request"] != b["brief"]["request"] and
             {**a["brief"], "request": b["brief"]["request"]} == b["brief"], "non_goal_variation")
        prior, roles = t["wording"]["prior"], u["wording"]["roles"]
        need(t["wording"]["roles"] == prior == u["wording"]["prior"] and
             roles.keys() == prior.keys() and sum(prior[k] != roles[k] for k in prior) == 2,
             "not_one_swap")


def treatment(block):
    active = block["arm"] in ACTIVE
    physical = "guarded" if active else block["arm"]
    intent = ("auto" if block["arm"] == "guarded" else
              ("repeat" if block["goal"] == "keep" else "adapt") if block["arm"] == "choice" else None)
    need(block["physicalArm"] == physical and block["requestedIntent"] == intent, "wrong_mode")


def check_session(block, s):
    treatment(block)
    need(all(same(v, s[k]) for k, v in block.items()) and type(s["cases"]) is int and
         s["cases"] == len(block["ids"]) > 0 and type(s["registrations"]) is int and
         s["extension"] == "0.2.4" and s["editor"] == "Visual Studio Code" and
         all(s[k] is True for k in ("productionReceive", "distinctApps", "distinctExtensionHosts",
                                     "changedGitCommit", "exitsObserved")) and
         all(type(s[k]) in (int, float) and math.isfinite(s[k]) for k in ("gapMs", "wallMs", "overheadMs")) and
         s["gapMs"] > 0 and s["wallMs"] > 0 and s["overheadMs"] >= 0 and
         valid_hash(s["receipt"]), "session_mismatch")


def check_assignment(r, w, b, task, model):
    need(all(same(r[k], b[k]) for k in FACTORS) and
         r["model"] == model and r["roleChange"] is False and r["category"] == task["category"] and
         r["repo"] == task["repo"] and r["id"] == task["id"], "wrong_treatment")
    expected = b["requestedIntent"] if r["registration"] in ("stored", "current_only") else None
    need(r["apiIntent"] == expected and all(r[k] == w[k] for k in ("goal", "physicalArm", "apiIntent")),
         "wrong_api_intent")
    need(r["actorDigest"] == w["actorDigest"] and valid_hash(r["actorDigest"]) and
         w["oldSource"] == task["oldSha"] and w["currentSource"] == task["newSha"], "source_identity")
    if b["arm"] in ACTIVE:
        status = r["anchor"]
        need(r["registration"] in ("stored", "current_only", "declined") and
             status in (None, "eligible", "current", "changed") and
             r["lens"] == (status is not None) and
             (valid_hash(r["packetDigest"]) if r["lens"] else r["packetDigest"] is None) and
             (status is None or (expected is not None and
                                  (r["registration"] == "stored" or status == "current"))) and
             (expected != "adapt" or status != "eligible") and
             r["initialExample"] == (status == "eligible") and
             r["initialSignature"] == (status in ("current", "changed")) and
             r["fallback"] == (status == "current" and r["registration"] == "current_only"),
             "wrong_guard_exposure")
    else:
        need(r["packetDigest"] is None and not r["lens"] and
             (r["arm"] == "m4" or r["anchor"] is None), "unexpected_guard_signal")
    if r["arm"] == "m4":
        need((r["registration"] == "stored" and r["anchor"] in ("hit", "blocked", "miss") or
              r["registration"] == "anchor_unavailable" and r["anchor"] == "unavailable") and
             r["m4SyncMs"] == w["recall"].get("stages", {}).get("syncMs"), "m4_sync")
    else:
        need(not w["recall"] and r["m4SyncMs"] is None, "unexpected_recall")


def check_mapping(r, w, sub, task, scene, binding, parser):
    """Independently derive role usage for every retained proposal, including refusals."""
    applied, passed = parser.check_submission(binding, r, sub)
    rejected = r["guardDeclined"]
    operation = r["operation"]
    need(type(r["checks"]) is int and r["checks"] == 3*int(applied) and
         rejected == bool(r["guardReason"]) == (w["declinedCall"] is not None) and
         r["conflict"] == (r["guardReason"] == "ROLE_CONFLICT"), "guard_ledger")
    need((not r["conflict"] or r["example"] and not r["priorRolesProposed"]) and
         (r["goal"] != "keep" or operation not in ("reuse", "write") or
          r["priorRolesProposed"] != r["proposalWrong"]), "role_implication")
    if not applied and not rejected:
        # Common-gate failures do not retain their raw model text.
        need(w["proposedDigest"] is None and w["finishCanonical"] is None,
             "unverified_expression")
        return
    if rejected:
        need(r["arm"] in ACTIVE and r["guardReason"] in
             ("ROLE_CONFLICT", "NO_EVIDENCE", "INVALID_CALL", "UNBINDABLE_CALL") and
             (r["guardReason"] == "NO_EVIDENCE") == (r["anchor"] is None), "decline_reason")
    expression = (sub["adapter"][len(binding["prefix"]):-len(binding["suffix"])]
                  if applied else w["declinedCall"])
    need(isinstance(expression, str) and expression == expression.strip() and
         fingerprint(expression.encode()) == w["proposedDigest"], "proposal_digest")
    variables, params = binding["variables"], binding["params"]
    assigned = parser.destinations(expression, variables, params)
    need(assigned is not None and r["proposalWrong"] == (assigned != binding["expected"]) and
         passed == (applied and assigned == binding["expected"]), "proposal_roles")
    old = assigned == task["wording"]["prior"]
    prior = scene["host"]["example"]
    syntax = parser.parse_call(expression, variables) == parser.parse_call(prior, variables)
    need(r["priorRolesProposed"] == old and r["priorRolesSaved"] == (old and applied) and
         r["matchedPrior"] == syntax, "prior_roles")
    if r["arm"] in ACTIVE:
        need(r["conflict"] == (r["example"] and not old), "conflict_condition")
    if operation == "reuse":
        need(r["adopted"] is True and r["example"] and expression == prior, "reuse_action")
    final = [e for e in w["events"] if e["name"] == "lab_finish" and e["decision"] is None]
    need(len(final) == 1 and operation in ("write", "reuse"), "missing_finish")
    # Only an exact match is reproducible from the stripped expression.
    code = "" if operation == "reuse" else expression
    canonical = final[0]["argumentDigest"] == digest(["lab_finish", operation, code, None])
    need(w["finishCanonical"] is canonical, "finish_argument_digest")


def check_turns(r, w):
    need(r["clientMs"] == w["client"]["ms"] and r["toolWarnings"] == w["client"].get("warnings", 0)
         and r["id"] == w["write"]["id"] and not (r["sourceRead"] and not r["read"]), "client_receipt")
    need(len(w["turns"]) == r["rounds"] and len(w["events"]) <= r["rounds"], "turn_count")
    for turn in w["turns"]:
        need(all(type(turn[k]) is int and turn[k] >= 0 for k in
                 ("httpIn", "httpOut", "inputTokens", "outputTokens", "round")) and
             all(valid_hash(turn[k]) for k in ("requestDigest", "responseDigest")) and
             all(type(turn[k]) in (int, float) and math.isfinite(turn[k]) and turn[k] >= 0
                 for k in ("loadMs", "modelMs", "clientDelayMs")), "invalid_turn")
    for event in w["events"]:
        need(all(valid_hash(event[k]) for k in ("digest", "argumentDigest")) and
             all(type(event[k]) is bool for k in ("prior", "signature", "excerpt")), "invalid_event")
    if r["clientOk"]:
        need(w["turns"] and w["turns"][-1]["selected"] == "text" and len(w["events"]) + 1 == len(w["turns"]),
             "terminal_event")
    if r["operation"] in ("invalid", "absent", "abstain"):
        need(not r["priorRolesProposed"] and not r["matchedPrior"], "not_a_proposal")


def verify_tables(order, sessions, tables, contracts, catalog, scenes, dates, model,
                  stats, parser, previous):
    """Check the sealed order before resampling. All table joins use (pair, id)."""
    check_contracts(catalog, scenes, contracts, parser)
    rows, subs, wire = tables
    sequence = [(b["pair"], k) for b in order for k in b["ids"]]
    need(all(list(t) == sequence for t in tables), "table_order")
    need([b["pair"] for b in order] == list(range(1, len(order) + 1)) and
         len(order) == len(sessions), "missing_pair")
    data = list(rows.values())
    stats.validate(data)
    for b, session in zip(order, sessions, strict=True):
        check_session(b, session)
        total = registered = 0
        for key in b["ids"]:
            ix = b["pair"], key
            r, sub, w = rows[ix], subs[ix], wire[ix]
            goal = b["goal"]
            t, scene = catalog[goal][key], scenes[goal][key]
            binding = contracts[goal][key]
            check_assignment(r, w, b, t, model)
            check_turns(r, w)
            check_mapping(r, w, sub, t, scene, binding, parser)
            if b["arm"] in ACTIVE:
                previous.guarded(r, w, sub, binding, t, dates)
            else:
                previous.first.confirm_step(r, w, sub, binding, t, b["physicalArm"], dates)
            total += r["elapsedMs"]
            need(abs(r["elapsedMs"] - r["initialMs"] - r["taskMs"] -
                     session["overheadMs"] / session["cases"]) < .002, "time_allocation")
            registered += int(b["arm"] in ACTIVE and r["registration"] == "stored")
        need(registered == session["registrations"] and abs(total - session["wallMs"]) < .1,
             "pair_accounting")
    return data


def audit(folder, recompute=True):
    """Use local pinned metadata only. The supplied ledger tree never enters sys.path."""
    sys.path[:0] = [str(HERE), str(HERE.parent / "replication"), str(HERE.parent / "independent")]
    import materials
    from materials import recheck
    import intent_stats as stats
    import rep_runner, verify_rep
    need(materials.HERE == HERE and stats.HERE == HERE and
         verify_rep.materials is materials and verify_rep.first.materials is materials, "module_identity")
    folder = Path(folder)
    codec = stats.core
    lock = read(HERE / "seal.json", codec)
    report = read(folder / "sessions.json", codec)
    check_lock(HERE, lock, report["config"], rep_runner)
    contracts = read(folder / "contracts.json", codec)
    order = read(HERE / "order.json", codec)
    verify_full_plan(lock, order, rep_runner)
    dates = read(HERE / "dates.json", codec)
    catalog = {g: materials.catalog(g) for g in stats.GOALS}
    scenes = {g: {k: materials.make(t) for k, t in table.items()} for g, table in catalog.items()}
    tables = tuple(recheck.records(folder / f) for f in ("rows.jsonl", "submissions.jsonl", "wire.jsonl"))
    data = verify_tables(order, report["sessions"], tables, contracts, catalog, scenes, dates,
                         lock["model"], stats, recheck, verify_rep)
    if recompute:
        need(same(stats.analyze(data), read(folder / "summary.json", codec)), "statistics_mismatch")
    print("Verified", len(catalog["keep"]), "owner(s),", len(data), "assignments,",
          len(order), "restart pairs,", sum(r["conflict"] for r in data), "role conflicts.")
    print("Noncanonical finish receipts:", sum(w["finishCanonical"] is False for w in tables[2].values()),
          "No rejected free text was reconstructed.")
    return data


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("folder", type=Path)
    cli.add_argument("--ledgers-only", action="store_true")
    args = cli.parse_args()
    try:
        need(__debug__, "assertions_required")
        audit(args.folder, not args.ledgers_only)
    except Mismatch as error:
        cli.exit(2, "HOLD: " + str(error) + "\n")
    except Exception:
        # Legacy checks use several local exceptions, including Skip. Do not
        # reproduce an input value, path or traceback in the public command.
        cli.exit(2, "HOLD: missing or inconsistent evidence\n")
