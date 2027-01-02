"""Cold native MCP pairs for two JS binding changes. No model, SDK or bridge."""
from __future__ import annotations

import argparse
from contextlib import closing
import hashlib
import importlib.util
import json
import math
import os
from pathlib import Path
import re
import secrets
import shutil
import sqlite3
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace

HERE = Path(__file__).resolve().parent
PINS = {
    "v5": ["3f07a9701457c1ff7529f7b14b2f6cb7410f59a6", "931c2b44079d4a17f5a125f9cfa14536c0810d16fb0af7c5538e9c9e3b944466"],
    "v6": ["fd7e0dca7d2ede97da3f604ff69155987ba77c48", "bdad3b6b02a1b1d51a1a4ad26357c7f3c862a6c641d39bb324726378fa866b97"],
}
SERVER = "ef48132527802e33f15906ec3bddcc5808634c554e31499f8a8be93bdd37c84a"
CLIENTS = {
    "codex": ("0.177.3", "93964f27dbf1e66e88abb933a8dc31e8e8985228ed3a12d001edff8753d082c2"),
    "opencode": ("1.3.14", "fd254474def7ee35f07416cf4674c361f07e7bcd9c7ffb284af21bb011066ee3"),
}
DRIVERS = {
    "native-write/native_write.py": "99ddac415cd07bc84abaa140bc2dbdcc0a0a9e6458dfd80988c93706cab77e85",
    "clients/codex_client.py": "e56b1fd9504ce046db20341eb7e9864ebcaf94fa02d361178a1d9a73fc4828fb",
    "clients/opencode_client.py": "c991e6a3e7439c0ce69ad406b5c0972d44ab6c480293572880e43862af3e2acc",
    "clients/windows_job.py": "cfbde5c376fffe3642ea4008c873f959fd7202bdadaa2c318340e1fb4fe9d4bf",
    "direct/direct.py": "036225aa4c60e261ae7a60674a59fe51952e5bdb655cc2eb7e5d386c42580ca5",
    "direct/job_watch.py": "03d486b76ab6649c1a9166ddb90bfd1a26f35d694bbaf9e75a38e8fb043dacc2",
}
TOOLS = ("memory_remember", "memory_recall")
CALLER = "symbol:policy.js#maxRetries"
VAR, METHOD = "symbol:policy.js#quota", "symbol:policy.js#Policy.quota"
JS = (
    b"var quota=()=>3;\nfunction maxRetries(){return quota();}\nfunction color(){return 'red';}\n",
    b"var quota=()=>3;\nvar spare,quota=()=>5;\nfunction maxRetries(){return quota();}\nfunction color(){return 'red';}\n",
    b"class Policy{ quota(){return 3;} }\nfunction maxRetries(){return new Policy().quota?.() ?? 5;}\n",
    b"class Policy{ quota(){return 3;} quota }\nfunction maxRetries(){return new Policy().quota?.() ?? 5;}\n",
    b"var quota=()=>3;\nfunction maxRetries(){return quota();}\nfunction color(){return 'blue';}\n",
)
# Indices and observed-JS oracle targets only. No expected retrieval outcomes.
CASES = {"var_redeclaration": (0, 1, VAR, 5), "class_field": (2, 3, METHOD, 5), "unrelated": (0, 4, VAR, 3)}
BLOCKERS = {"source-digest-mismatch", "source-version-mismatch", "source-invalidated", "source-unavailable"}


class Rejected(ValueError):
    """Only fixed, local diagnostic codes may be copied into the report."""


def require(condition, reason="inconsistent_evidence"):
    if not condition:
        raise Rejected(reason)


def fields(obj, names):
    require(type(obj) is dict and set(obj) == set(names.split()), "unexpected_fields")


def number(value):
    return type(value) in (int, float) and math.isfinite(value) and value >= 0


def count(value):
    return type(value) is int and value >= 0


def digest(blob):
    return hashlib.sha256(blob).hexdigest()


def script_hash(path):
    return digest(path.read_bytes().replace(b"\r\n", b"\n"))


def decode(text):
    def unique(pairs):
        require(len(dict(pairs)) == len(pairs), "duplicate_key")
        return dict(pairs)
    return json.loads(text, object_pairs_hook=unique, parse_constant=lambda _: require(False, "nonfinite"))


def matrix():
    for i, case in enumerate(CASES):
        for j, client in enumerate(CLIENTS):
            for version in (tuple(PINS) if (i + j) % 2 == 0 else tuple(reversed(PINS))):
                yield version, client, case


def pins():
    for commit, tree in PINS.values():
        require(re.fullmatch("[a-f0-9]{40}", commit) and re.fullmatch("[a-f0-9]{64}", tree), "unlocked_build")
    require(all(a != b for a, b in zip(*PINS.values())), "same_build")


def protected(d, text):
    return d.marker in text or "maxRetries returns 3" in text


def targets(d, value):
    if type(value) is list:
        for item in value:
            targets(d, item)
    elif type(value) is dict:
        require(value.get("scopeId", d.scope) == d.scope and value.get("claimId", d.claim) == d.claim
                and value.get("sourceId", CALLER) in d.sources
                and all(item in d.sources for item in value.get("sourceIds", [])), "foreign_target")
        for item in value.values():
            targets(d, item)


def inspect_payload(d, value):
    """Only the authorized hit can contain the old assertion or its random marker."""
    require(value.get("ok") is True)
    targets(d, value)
    if d.tool == TOOLS[0]:
        fields(value, "ok claimId status policy statement sources eligible blockers nextActions")
        require(value["status"] == "confirmed" and value["policy"] == "grounded" and value["eligible"] is True
                and value["blockers"] == [] and value["claimId"] == d.claim and value["statement"] == d.statement,
                "seed_not_confirmed")
        refs = value["sources"]
        require([r["sourceId"] for r in refs] == d.sources, "wrong_bindings")
        for ref in refs:
            fields(ref, "sourceId sourceVersion sourceDigest")
            require(ref["sourceVersion"] == "git:" + d.head and re.fullmatch("[a-f0-9]{64}", ref["sourceDigest"]))
        d.refs = refs
        return {"stored": True, "boundSources": 2, "statementEcho": True}
    fields(value, "ok observation scopeId query limit hits staleHints syncSummary nextActions")
    require(d.tool == TOOLS[1] and value["scopeId"] == d.scope and value["query"] == d.key
            and value["limit"] == 10, "wrong_scope_or_query")
    fields(value["observation"], "basis checkedAt lastSyncAt")
    require(value["observation"]["basis"] == "workspace_sync" and value["observation"]["lastSyncAt"])
    sync, hits, hints = value["syncSummary"], value["hits"], value["staleHints"]
    fields(sync, "scannedFiles updatedSources removedSources driftedClaimIds durationMs trackedSources skippedSources head workspaceDirty traceEvents")
    require(sync["head"] == d.head and sync["workspaceDirty"] is False and sync["scannedFiles"] == 1
            and sync["trackedSources"] == 2 and sync["driftedClaimIds"] in ([], [d.claim]), "sync_mismatch")
    require(type(hits) is list and type(hints) is list and len(hits) + len(hints) <= 1, "excess_results")
    require(not protected(d, json.dumps(value | {"hits": []})), "old_metadata")
    blockers = []
    if hits:
        hit = hits[0]
        fields(hit, "claimId statement scopeId sourceVersion sourceDigest sources method eligibilityReasons")
        require(hit["claimId"] == d.claim and hit["scopeId"] == d.scope and hit["statement"] == d.statement
                and hit["sources"] == d.refs and hit["method"] == "lexical", "foreign_hit")
        require(not protected(d, json.dumps(hit | {"statement": ""})), "marker_outside_statement")
    else:
        forbidden = {"statement", "sourceVersion", "sourceDigest", "content", "example", "sources"}
        require(not d.wire_protected and not forbidden.intersection(d.driver.keys(value)), "old_disclosure")
        if hints:
            hint = hints[0]
            fields(hint, "claimId status blockers")
            require(hint["claimId"] == d.claim and hint["status"] == "confirmed" and hint["blockers"], "foreign_hint")
            for item in hint["blockers"]:
                fields(item, "code sourceId")
                require(item["code"] in BLOCKERS and item["sourceId"] in d.sources, "foreign_blocker")
                blockers.append([d.sources.index(item["sourceId"]), item["code"]])
    d.sync = sync
    return dict(status="hit" if hits else "blocked" if hints else "miss", hits=len(hits), hints=len(hints),
                oldExamplePresent=bool(hits), blockers=blockers, headMatches=True, syncMs=sync["durationMs"],
                updated=sync["updatedSources"], removed=sync["removedSources"], drifted=len(sync["driftedClaimIds"]))


def inspect_events(d, out, err):
    if d.tool == TOOLS[1] and not (d.record and d.record["hits"]):
        require(not protected(d, (out + err).decode("utf-8", "replace")), "old_client_output")
    for line in out.splitlines():
        if not line.startswith(b"{"):
            continue
        event = decode(line)
        if d.codex:
            item = event.get("item", {})
            if event.get("type") != "item.completed" or item.get("type") != "mcp_tool_call":
                continue
            require(item["server"] == "kairos" and item["tool"] == d.tool, "wrong_event")
            result = item.get("result") or {}
            for key in ("structuredContent", "structured_content"):
                if result.get(key) is not None:
                    require(d.record and digest(json.dumps(result[key], sort_keys=True).encode())
                            == d.record["payloadSha256"], "conflicting_event_result")
            args = item["arguments"]
        else:
            if event.get("type") != "tool_use":
                continue
            require(event["part"]["tool"] == "kairos_" + d.tool, "wrong_event")
            args = event["part"]["state"]["input"]
        require(json.dumps(decode(args) if type(args) is str else args, sort_keys=True)
                == json.dumps(d.arguments, sort_keys=True), "event_arguments_changed")


def private_driver():
    for rel, expected in DRIVERS.items():
        require(script_hash(HERE.parent / rel) == expected, "driver_changed")
    spec = importlib.util.spec_from_file_location("displacement_native", HERE / "native_write.py")
    native = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(native)
    original, parse, configure = native.isolated_clients, native.parse_request, native.launch_config
    native.json = SimpleNamespace(loads=decode, dumps=json.dumps)

    def isolated(current, version, build, client, tool, arguments):
        # The old "m4" slot accepts an external dist while loading only local,
        # pinned Python drivers. Its digest always comes from this pair's pin.
        native.TREES = {"m4": PINS[version][1]}
        previous = sys.path[:]
        try:
            driver, mod, server = original(current, "m4", build, client, tool, arguments)
        finally:
            sys.path[:] = previous
        require((mod.VERSION, mod.EXE_SHA256) == CLIENTS[client] and digest(server.read_bytes()) == SERVER,
                "runtime_mismatch")
        driver.json = native.json
        return driver, mod, server

    def request(d, data):
        function, outputs = parse(d, data)
        if d.tool == TOOLS[1]:
            d.wire_protected = protected(d, native.canonical(data))
            if not outputs:
                native.guard(not d.wire_protected, "old_in_prompt")
            else:
                native.guard(native.canonical(data).count(d.marker) == native.canonical(outputs[0][1]).count(d.marker),
                             "marker_outside_receipt")
        return function, outputs

    def launch(d, *args):
        argv, env = configure(d, *args)
        summary = d.module._summary

        def checked(code, out, err, started):
            inspect_events(d, out, err)
            return summary(code, out, err, started)
        d.module._summary = checked
        return argv, env

    native.isolated_clients, native.parse_request = isolated, request
    native.launch_config, native.inspect_payload = launch, inspect_payload
    return native


def prepare(native, d, index):
    # Only these constant programs, never disk bytes or client input, reach Node.
    program = JS[index]
    path = d.repo / "policy.js"
    path.write_bytes(program)
    native.run_local(d, d.git, ["-c", "core.autocrlf=false", "add", "--", "policy.js"])
    native.run_local(d, d.git, ["-c", "user.name=Fixture", "-c", "user.email=test@example.invalid",
                               "-c", "commit.gpgSign=false", "commit", "-qm", "synthetic policy"])
    d.head = native.run_local(d, d.git, ["rev-parse", "--short", "HEAD"]).decode("ascii")
    d.content = program
    require(path.read_bytes() == program, "fixture_changed")
    value = native.run_local(d, d.node, ["--input-type=module", "-"],
                             program + b"process.stdout.write(String(maxRetries()));")
    require(value in (b"3", b"5"), "bad_oracle")
    return int(value)


def inspect_store(d):
    """Read only the generated database after both native processes have exited."""
    require(d.db.resolve() == d.root / "state/store.db" and d.db.is_file(), "unexpected_database")
    with closing(sqlite3.connect(d.db.as_uri() + "?mode=ro", uri=True)) as db:
        rows = lambda sql: db.execute(sql).fetchall()
        require(rows("SELECT id,state FROM scopes") == [(d.scope, "active")], "wrong_scope")
        claims = rows("SELECT scope_id,id,status,statement,source_refs_json FROM claims")
        require(len(claims) == 1 and claims[0][:4] == (d.scope, d.claim, "confirmed", d.statement)
                and decode(claims[0][4]) == d.refs, "claim_changed")
        commands = rows("SELECT scope_id,id,result FROM commands")
        require(len(commands) == 1 and commands[0][0] == d.scope and not rows("SELECT 1 FROM receipts")
                and not rows("SELECT 1 FROM claim_reviews"), "extra_writes")
        receipt = decode(commands[0][2])
        fields(receipt, "command status")
        cmd = receipt["command"]
        fields(cmd, "kind scopeId now commandId claimId statement sourceVersion sourceDigest sources confirmationPolicy")
        require(receipt["status"] == "persisted" and cmd["kind"] == "propose_claim" and cmd["scopeId"] == d.scope
                and cmd["commandId"] == commands[0][1] and cmd["claimId"] == d.claim and cmd["statement"] == d.statement
                and cmd["sources"] == d.refs and cmd["confirmationPolicy"] == "grounded", "wrong_receipt")
        current = rows("SELECT scope_id,id,source_version,source_digest,invalidated_at FROM sources")
        require(sorted(r[:2] for r in current) == sorted((d.scope, s) for s in d.sources), "unexpected_source")
        removed = sum(r[4] is not None for r in current)
        updated = sum(r[2:4] != (ref["sourceVersion"], ref["sourceDigest"]) for r in current
                      for ref in d.refs if r[1] == ref["sourceId"])
        require((updated, removed) == ((0, 0) if d.tool == TOOLS[0] else
                (d.sync["updatedSources"], d.sync["removedSources"])), "source_state_mismatch")
        return digest(commands[0][2].encode())


def pair(native, build, version, client, case):
    start, end, helper, expected = CASES[case]
    current = HERE.parents[2]
    d = SimpleNamespace(name=client, codex=client == "codex", version=version, case=case, repeat=1, choose=None,
                        git=shutil.which("git.exe"), node=shutil.which("node.exe"), sources=[CALLER, helper])
    require(d.git and d.node, "runtime_missing")
    with TemporaryDirectory(dir=HERE, prefix="displacement-") as tmp:
        d.root = Path(tmp)
        d.repo, d.db, home = d.root / "repo", d.root / "state/store.db", d.root / "git"
        for path in (d.repo, d.db.parent, home):
            path.mkdir()
        _, setup, server = native.isolated_clients(current, version, build, "codex", TOOLS[0], {})
        d.setup_env = native.git_env(setup._environment(home), d.git, home)
        native.run_local(d, d.git, ["init", "-q"])
        d.key, d.marker, d.claim, d.scope = ["fixture_" + secrets.token_hex(10) for _ in range(4)]
        d.statement = d.key + " maxRetries returns 3. Example marker " + d.marker
        initial = prepare(native, d, start)
        require(initial == 3 and not d.db.exists(), "bad_seed")
        head = d.head
        seed, first = native.session(d, "seed", current, build)
        require(seed["verified"], "seed_failed")
        saved = inspect_store(d)
        actual = prepare(native, d, end)
        require(actual == expected and head != d.head, "bad_transition")
        recall, second = native.session(d, "recall", current, build)
        require(recall["verified"] and saved == inspect_store(d), "recall_failed")
        require(first[0] != second[0] and first[1] and second[1] and first[1].isdisjoint(second[1]), "warm_restart")
        verify_session(seed, client, 0)
        verify_session(recall, client, 1)
        return dict(client=client, version=version, case=case, clientVersion=d.module.VERSION,
                    clientSha256=d.module.EXE_SHA256, serverSha256=digest(server.read_bytes()),
                    initial=initial, current=actual, headChanged=True, observedRestart=True,
                    singleReceiptSha256=saved, sessions=[seed, recall])


def verify_session(row, client, i):
    fields(row, "phase tool allowed clientMs startupMs verified processes summary http result reason eventMatchesWire")
    codex, tool = client == "codex", TOOLS[i]
    require(row["phase"] == ("seed", "recall")[i] and row["tool"] == tool and row["reason"] is None)
    require(row["allowed"] == [tool if codex else "kairos_" + tool] and row["verified"] is True
            and row["eventMatchesWire"] is True and number(row["clientMs"]) and number(row["startupMs"])
            and row["startupMs"] <= row["clientMs"] and len(row["http"]) == 2)
    for http in row["http"]:
        fields(http, "inputBytes responseBytes")
        require(all(count(x) and x > 0 for x in http.values()) and http["inputBytes"] < 200000)
    proc, summary, r = row["processes"], row["summary"], row["result"]
    fields(proc, "observedCli cliExited nodeChildrenExited observedNodeChildren")
    require(all(proc[k] is True for k in ("observedCli", "cliExited", "nodeChildrenExited"))
            and count(proc["observedNodeChildren"]) and proc["observedNodeChildren"] == 1)
    fields(summary, "exit ms completed calls steps errors timeout stderr_bytes stdout_bytes" + (" warnings" if codex else ""))
    require(summary["completed"] is True and summary["timeout"] is False and summary["errors"] == []
            and summary["calls"] == [tool] and summary["exit"] == 0 and summary["steps"] == 2
            and all(count(summary.get(k, 0)) for k in ("exit", "ms", "steps", "stderr_bytes", "stdout_bytes", "warnings")))
    require(re.fullmatch("[a-f0-9]{64}", r["payloadSha256"]) and type(r["nativeTimingHeader"]) is bool
            and count(r["matchingCopies"]) and r["matchingCopies"] in (1, 2))
    common = " payloadSha256 nativeTimingHeader matchingCopies"
    if not i:
        fields(r, "stored boundSources statementEcho" + common)
        require(r["stored"] is True and r["boundSources"] == 2 and r["statementEcho"] is True)
    else:
        fields(r, "status hits hints oldExamplePresent blockers headMatches syncMs updated removed drifted" + common)
        require(all(count(r[k]) for k in ("hits", "hints", "updated", "removed", "drifted"))
                and r["updated"] + r["removed"] <= 2 and r["drifted"] <= 1 and r["headMatches"] is True
                and number(r["syncMs"]) and r["status"] in ("hit", "blocked", "miss"))
        require(r["hits"] == int(r["status"] == "hit") and r["hints"] == int(r["status"] == "blocked")
                and r["oldExamplePresent"] is bool(r["hits"]) and type(r["blockers"]) is list
                and bool(r["blockers"]) == bool(r["hints"]))
        for source, code in r["blockers"]:
            require(count(source) and source in (0, 1) and code in BLOCKERS)
    return r["payloadSha256"]


def header():
    pins()
    return dict(kind="native-displacement", driver="fixed-protocol", realModel=False, sdk=False,
                pins=PINS, scriptSha256=script_hash(Path(__file__)))


def verify(data):
    """Check the redacted matrix only. No subprocess, network, workspace or native module import."""
    expected = header()
    fields(data, " ".join(expected) + " pairs")
    require(json.dumps({k: data[k] for k in expected}, sort_keys=True) == json.dumps(expected, sort_keys=True))
    hashes, counts = set(), {}
    for p, (version, client, case) in zip(data["pairs"], matrix(), strict=True):
        fields(p, "client version case clientVersion clientSha256 serverSha256 initial current headChanged observedRestart singleReceiptSha256 sessions")
        require((p["version"], p["client"], p["case"]) == (version, client, case)
                and (p["clientVersion"], p["clientSha256"]) == CLIENTS[client] and p["serverSha256"] == SERVER)
        require(p["initial"] == 3 and p["current"] == CASES[case][3] and p["headChanged"] is True
                and p["observedRestart"] is True and len(p["sessions"]) == 2)
        require(re.fullmatch("[a-f0-9]{64}", p["singleReceiptSha256"]))
        hashes.add(p["singleReceiptSha256"])
        for i, row in enumerate(p["sessions"]):
            hashes.add(verify_session(row, client, i))
        status = p["sessions"][1]["result"]["status"]
        group = counts.setdefault(version, dict(hit=0, blocked=0, miss=0, staleAllowed=0, unrelatedHit=0))
        group[status] += 1
        group["staleAllowed"] += status == "hit" and p["current"] != 3
        group["unrelatedHit"] += status == "hit" and case == "unrelated"
    require(len(hashes) == 36, "reused_receipt")
    return dict(pairs=12, coldSessions=24, versions=counts)


def main():
    parser = argparse.ArgumentParser()
    modes = parser.add_mutually_exclusive_group(required=True)
    modes.add_argument("--verify", type=Path)
    modes.add_argument("--out", type=Path)
    parser.add_argument("--v5", type=Path)
    parser.add_argument("--v6", type=Path)
    args = parser.parse_args()
    for path in vars(args).values():
        if path is not None:
            require(not str(path).startswith(("//", "\\\\")), "local_paths_only")
    if args.verify:
        require(args.v5 is None and args.v6 is None, "verify_only")
        return verify(decode(args.verify.read_text(encoding="utf-8")))
    report = header() | {"pairs": []}
    require(os.name == "nt" and sys.flags.isolated and sys.flags.no_site and sys.dont_write_bytecode
            and args.v5 and args.v6, "requires_isolated_windows")
    out = args.out.resolve()
    require(out.parent == HERE and out.suffix == ".json" and not out.exists(), "new_local_output_required")
    native = private_driver()
    builds = {v: getattr(args, v).resolve(strict=True) for v in PINS}
    for version, build in builds.items():
        require(not str(build).startswith(("//", "\\\\")), "local_build_required")
        native.isolated_clients(HERE.parents[2], version, build, "codex", TOOLS[0], {})
    with out.open("x", encoding="utf-8", newline="\n") as stream:
        try:
            for version, client, case in matrix():
                report["pairs"].append(pair(native, builds[version], version, client, case))
            return verify(report)
        except Exception as error:
            report["stopped"] = dict(version=version, client=client, case=case,
                                     reason=str(error) if isinstance(error, Rejected) else type(error).__name__)
            raise
        finally:
            json.dump(report, stream, indent=2, allow_nan=False)
            stream.write("\n")


if __name__ == "__main__":
    try:
        print(json.dumps(main(), sort_keys=True))
    except Exception as error:
        print("displacement stopped", str(error) if isinstance(error, Rejected) else type(error).__name__, file=sys.stderr)
        sys.exit(2)
