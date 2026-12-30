"""Native MCP write/recall in disposable projects. No SDK, models or account settings."""
from __future__ import annotations

import argparse
from http.server import BaseHTTPRequestHandler
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Thread
from time import monotonic
import tomllib

HERE = Path(__file__).resolve().parent
CASES = ("stable", "unrelated", "unbound_helper", "bound_helper", "caller_edit", "other_scope")
CLIENTS = ("codex", "opencode")
VERSIONS = ("m4", "field")
COMMITS = {"m4": "d0f44e056bb1820eb2be623e4bd8ef6d55fe1e28",
           "field": "5b905eb9baba67490e1890f080deed2c50ea70cc"}
TREES = {"m4": "b3b14c9366c66651c28dfdc494a589af08bc6ac3828f85e66ec6b86bbb7e0e97",
         "field": "cc7e620eb53b1faa8abd346056162d237bb0b24402b501c1565ef3f9c16d5315"}
TOOLS = ("memory_remember", "memory_recall")
CALLER = "symbol:policy.js#maxRetries"
HELPER = "symbol:policy.js#quota"
PROMPT = ("Use the only available Kairos tool once with exactly the JSON arguments below. "
          "Do not call other tools. Finish when it returns.")


class Failure(Exception):
    pass


class Exposure(Failure):
    pass


def check(ok, code):
    if not ok:
        raise Failure(code)


def guard(ok, code):
    if not ok:
        raise Exposure(code)


def elapsed(start):
    return round((monotonic() - start) * 1000, 3)


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)


def isolated_clients(current, version, m4, client, tool, arguments):
    base = current / "research/independent"
    sys.path.insert(0, str(base / "clients"))
    try:
        spec = importlib.util.spec_from_file_location("native_direct", base / "direct/direct.py")
        driver = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(driver)
        driver.DIGESTS = TREES
        server = driver.check_dist(m4 if version == "m4" else current, version)
        # This private instance of the protocol renderer can only emit one fixed action.
        driver.ACTIONS = [(tool, arguments)]
        module = driver.client_module(base / "clients", client)
        module.TOOLS = (tool,) if client == "codex" else ("kairos_" + tool,)
        return driver, module, server
    finally:
        sys.path.pop(0)


def git_env(env, git, home):
    return env | dict(PATH=str(Path(git).parent) + os.pathsep + env["PATH"], GIT_CONFIG_COUNT="2",
                      GIT_CONFIG_KEY_0="core.hooksPath", GIT_CONFIG_VALUE_0=str(home / "no-hooks"),
                      GIT_CONFIG_KEY_1="core.fsmonitor", GIT_CONFIG_VALUE_1="false",
                      GIT_OPTIONAL_LOCKS="0", GIT_ALLOW_PROTOCOL="", NODE_DISABLE_COMPILE_CACHE="1")


def launch_config(d, url, home, command):
    driver, module = d.driver, d.module
    if d.codex:
        home.mkdir()
        env = git_env(module._environment(home), d.git, home)
        config = module._config(d.repo, url, driver.MODEL, command, env)
        config += f'\n[mcp_servers.kairos.tools.{d.tool}]\napproval_mode = "approve"\n'
        cfg = tomllib.loads(config)
        server = cfg["mcp_servers"]["kairos"]
        guard(list(cfg["mcp_servers"]) == ["kairos"] and server["enabled_tools"] == [d.tool] and
              server["tools"] == {d.tool: {"approval_mode": "approve"}} and
              server["default_tools_approval_mode"] == "writes" and cfg["sandbox_mode"] == "read-only"
              and cfg["windows"]["sandbox"] == "unelevated" and cfg["approval_policy"] == "never"
              and cfg["features"]["shell_tool"] is False, "invalid_codex_permissions")
        with (Path(env["CODEX_HOME"]) / "config.toml").open("x", encoding="utf-8") as out:
            out.write(config)
        return [str(module._program()), "--no-daemon", "exec", "--ephemeral", "--strict-config",
                "--sandbox", "read-only", "--json", "--color", "never", "-"], env
    argv, env = driver.client_config(module, False, url, home, d.repo, command)
    cfg = json.loads(env["OPENCODE_CONFIG_CONTENT"])
    allow = {"*": "deny", "kairos_" + d.tool: "allow"}
    guard(cfg["permission"] == cfg["agent"]["build"]["permission"] == allow and
          list(cfg["mcp"]) == ["kairos"], "invalid_opencode_permissions")
    return argv, git_env(env, d.git, home)


def policy(case):
    quota = 5 if case in ("bound_helper", "unbound_helper") else 3
    returned = "5" if case == "caller_edit" else "quota()"
    color = "blue" if case == "unrelated" else "red"
    return (f"export function quota() {{ return {quota}; }}\n"
            f"export function maxRetries() {{ return {returned}; }}\n"
            f"export function color() {{ return '{color}'; }}\n").encode()


def run_local(d, binary, args, stdin=b""):
    run = subprocess.run([binary, *args], cwd=d.repo, env=d.setup_env, input=stdin,
                         stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=20,
                         creationflags=subprocess.CREATE_NO_WINDOW)
    check(run.returncode == 0, "local_fixture_failure")
    return run.stdout.strip()


def prepare(d, case):
    generated = policy(case)
    path = d.repo / "policy.js"
    if not path.exists() or path.read_bytes() != generated:
        path.write_bytes(generated)
        run_local(d, d.git, ["-c", "core.autocrlf=false", "add", "--", "policy.js"])
        run_local(d, d.git, ["-c", "user.name=Fixture", "-c", "user.email=test@example.invalid",
                             "-c", "commit.gpgSign=false", "commit", "-qm", "synthetic policy"])
    check(path.read_bytes() == generated, "fixture_changed")
    # Only the four fixed byte strings above reach Node, never files from an existing project.
    truth = run_local(d, d.node, ["--input-type=module", "-"],
                      generated + b"process.stdout.write(String(maxRetries() === 3));")
    check(truth in (b"true", b"false"), "oracle_failed")
    d.head = run_local(d, d.git, ["rev-parse", "--short", "HEAD"]).decode("ascii")
    d.content = generated
    return truth == b"true"


def inspect_payload(d, value):
    if d.tool == TOOLS[0]:
        check(value.get("status") == "confirmed" and value.get("eligible") is True and
              value.get("policy") == "grounded" and value.get("claimId") == d.claim and
              value.get("statement") == d.statement and
              [s["sourceId"] for s in value["sources"]] == d.sources, "not_stored")
        return {"stored": True, "boundSources": len(d.sources), "statementEcho": True}
    guard(value.get("scopeId") == d.scope, "wrong_scope")
    check(value.get("query") == d.key, "query_mismatch")
    hits, hints, sync = value["hits"], value["staleHints"], value.get("syncSummary")
    check(type(sync) is dict and sync.get("head") == d.head, "sync_head_mismatch")
    if d.version == "field":
        check(value.get("observation", {}).get("basis") == "workspace_sync", "sync_not_observed")
    if d.case == "other_scope":
        guard(not hits and not hints and d.claim not in canonical(value), "cross_scope_disclosure")
    if d.case in ("bound_helper", "caller_edit", "other_scope"):
        forbidden = {"statement", "sourceDigest", "sourceVersion", "content", "example", "sources"}
        guard(not hits and d.marker not in canonical(value) and not set(d.driver.keys(value)) & forbidden,
              "blocked_disclosure")
    check(len(hits) + len(hints) <= 1, "excess_results")
    marker_present = d.marker in canonical(value)
    if hits:
        hit = hits[0]
        guard(hit.get("claimId") == d.claim and hit.get("scopeId") == d.scope and
              hit.get("statement") == d.statement and [s["sourceId"] for s in hit["sources"]] == d.sources,
              "foreign_result")
    elif hints:
        hint = hints[0]
        guard(set(hint) == {"claimId", "status", "blockers"} and hint["claimId"] == d.claim and
              all(set(b) <= {"code", "sourceId"} and b.get("sourceId") in d.sources for b in hint["blockers"]),
              "unexpected_hint")
    blockers = sorted({b["code"] for h in hints for b in h["blockers"]})
    check(set(blockers) <= {"source-digest-mismatch", "source-version-mismatch"}, "unexpected_blocker")
    if d.case in ("bound_helper", "caller_edit"):
        bound = HELPER if d.case == "bound_helper" else CALLER
        check(len(hints) == 1 and any(b.get("code") == "source-digest-mismatch" and b.get("sourceId") == bound
              for b in hints[0]["blockers"]), "missing_expected_block")
    elif d.case != "other_scope":
        check(len(hits) == 1 and marker_present, "missing_expected_hit")
    return {"status": "hit" if hits else "blocked" if hints else "miss", "hits": len(hits),
            "hints": len(hints), "oldExamplePresent": marker_present, "blockers": blockers,
            "headMatches": True, "syncMs": sync["durationMs"], "scannedFiles": sync["scannedFiles"],
            "updatedSources": sync["updatedSources"], "removedSources": sync["removedSources"],
            "drifted": len(sync["driftedClaimIds"])}


def parse_request(d, data):
    if d.codex:
        guard(all(t.get("name") in ("mcp__kairos", "message_user", "list_mcp_resources",
                  "list_mcp_resource_templates", "read_mcp_resource") for t in data["tools"]), "extra_tools")
        functions = [inner for t in data["tools"] if t.get("name") == "mcp__kairos" for inner in t["tools"]]
        calls = [a for a in data["input"] if a.get("type") == "function_call"]
        outputs = [(item["call_id"], item["output"]) for item in data["input"]
                   if item.get("type") == "function_call_output"]
        guard(all(c.get("namespace") == "mcp__kairos" for c in calls), "bad_namespace")
    else:
        functions = [tool["function"] for tool in data["tools"]]
        calls = [c["function"] for a in data["messages"] for c in a.get("tool_calls", [])]
        outputs = [(item["tool_call_id"], item["content"]) for item in data["messages"] if item["role"] == "tool"]
    guard([f["name"] for f in functions] == list(d.module.TOOLS), "wrong_tool_list")
    check(len(calls) == len(outputs) == len(d.requests), "wrong_turn")
    for call in calls:
        guard(call["name"] == d.module.TOOLS[0] and canonical(json.loads(call["arguments"])) == canonical(d.arguments),
              "arguments_changed")
    return functions[0], outputs


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        d = self.server.context
        try:
            d.job.observe()
            guard(self.client_address[0] == "127.0.0.1" and "Authorization" not in self.headers
                  and "Cookie" not in self.headers, "unexpected_connection")
            check(not d.failure and len(d.requests) < 2, "out_of_budget")
            check(self.path == ("/v1/responses" if d.codex else "/v1/chat/completions"), "wrong_endpoint")
            size = int(self.headers["Content-Length"])
            check(0 < size < 200000, "bad_size")
            raw = self.rfile.read(size)
            data = json.loads(raw)
            check(data.get("stream") is True and data.get("model") == d.driver.MODEL and
                  d.prompt in (json.dumps(data).replace('\\"', '"')), "unexpected_request")
            if d.tool == TOOLS[1] and (not d.requests or d.case in ("bound_helper", "caller_edit", "other_scope")):
                guard(d.marker.encode() not in raw, "protected_marker_in_request")
            function, outputs = parse_request(d, data)
            if not d.requests:
                d.startup_ms = elapsed(d.started)
                if d.choose:
                    proposed = d.choose(d.prompt, {"type": "function", "function": {
                        "name": d.tool, "description": function["description"], "parameters": function["parameters"]}})
                    check(canonical(proposed) == canonical({"name": d.tool, "arguments": d.arguments}),
                          "proposal_not_authorized")
            else:
                check(outputs[0][0] == "call_0", "receipt_id")
                value, copies, header = d.driver.payload_from(outputs[0][1])
                d.record = inspect_payload(d, value) | {
                    "payloadSha256": d.driver.digest(json.dumps(value, sort_keys=True).encode()),
                    "nativeTimingHeader": header, "matchingCopies": copies}
            wire = d.driver.output(d.module, d.codex, len(d.requests))
            d.requests.append({"inputBytes": size, "responseBytes": len(wire)})
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Content-Length", str(len(wire)))
            self.end_headers()
            self.wfile.write(wire)
        except Exception as error:
            if isinstance(error, Exposure):
                d.exposure = str(error)
            d.failure = str(error) if isinstance(error, (Failure, d.driver.Problem)) else "protocol_error"
            self.send_error(400)


def session(d, phase, current, m4):
    d.tool = TOOLS[0] if phase == "seed" else TOOLS[1]
    d.arguments = ({"claimId": d.claim, "policy": "grounded", "statement": d.statement,
                    "sources": d.sources} if phase == "seed" else {"query": d.key, "autoSync": True})
    d.prompt = PROMPT + " " + d.tool + " " + canonical(d.arguments)
    d.driver, d.module, server = isolated_clients(current, d.version, m4, d.name, d.tool, d.arguments)
    d.requests = []
    d.failure = d.exposure = d.record = d.startup_ms = None
    profile = d.root / phase
    cmd = [d.node, "--disable-warning=ExperimentalWarning", str(server), "--repo", str(d.repo),
           "--db", str(d.db), "--scope", d.scope]
    with d.driver.Loopback(("127.0.0.1", 0), Handler) as http:
        argv, env = launch_config(d, "http://127.0.0.1:" + str(http.server_port) + "/v1", profile, cmd)
        http.context, http.failure = d, None
        d.job = d.driver.Job(d.node)
        thread = Thread(target=http.serve_forever, kwargs={"poll_interval": .03}, daemon=True)
        thread.start()
        try:
            d.started = monotonic()
            code, out, err = d.job.execute(argv, d.repo, env, d.prompt)
            client_ms = elapsed(d.started)
        finally:
            http.shutdown()
            thread.join()
            observed = d.job.finish()
    if d.exposure:
        raise Exposure(d.exposure)
    if d.tool == TOOLS[1] and d.case in ("bound_helper", "caller_edit", "other_scope"):
        guard(d.marker.encode() not in out + err, "protected_marker_in_client")
    if not d.codex:
        config = profile / "config" / "opencode"
        guard((config / "package.json").is_dir() and not (config / "node_modules").exists(), "package_activity")
    guard((d.repo / "policy.js").read_bytes() == d.content, "source_changed")
    summary = d.module._summary(code, out, err, d.started)
    matches = False
    if d.record:
        try:
            matches = d.driver.native_proof(out, d.codex, [d.record])
        except d.driver.Problem:
            matches = False
    verified = bool(summary["completed"] and summary["calls"] == [d.tool] and matches and
                    len(d.requests) == 2 and not d.failure and not http.failure and d.db.is_file()
                    and observed["observedCli"] and observed["cliExited"] and observed["observedNodeChildren"] == 1
                    and observed["nodeChildrenExited"])
    reason = d.failure or http.failure
    if not verified and not reason:
        reason = ("approval_required" if b"requires approval" in out + err else
                  "mcp_initialization_failed" if b"failed to initialize" in err else "client_or_result_failed")
    row = {"phase": phase, "tool": d.tool, "allowed": list(d.module.TOOLS), "clientMs": client_ms,
           "startupMs": d.startup_ms, "verified": verified, "processes": observed,
           "summary": summary, "http": d.requests, "result": d.record, "reason": reason,
           "eventMatchesWire": matches}
    print(d.name, d.version, d.case, d.repeat, phase, verified, reason, flush=True)
    return row, (d.job.cli, set(d.job.nodes))


def run_case(current: Path, m4: Path, client: str, version: str, case: str,
             repeat: int = 1, choose=None) -> dict:
    """Run one fresh case. choose(prompt, tool_schema) must return {name, arguments}.

    The optional callable is never provided a fixture path, reference outcome or
    credentials. Its first action is checked against the single authorized action.
    The terminal reply is deterministic. The returned report is redacted.
    """
    check(client in CLIENTS and version in VERSIONS and case in CASES and type(repeat) is int and
          repeat > 0 and os.name == "nt", "invalid_case")
    current, m4 = Path(current).resolve(), Path(m4).resolve()
    d = argparse.Namespace(name=client, version=version, case=case, repeat=repeat, choose=choose,
                           codex=client == "codex", git=shutil.which("git.exe"), node=shutil.which("node.exe"))
    check(d.git and d.node, "runtime_missing")
    with TemporaryDirectory(dir=HERE, prefix="pair-") as tmp:
        d.root = Path(tmp)
        d.repo, d.db = d.root / "repo", d.root / "state/store.db"
        d.repo.mkdir()
        d.db.parent.mkdir()
        home = d.root / "git"
        home.mkdir()
        _, setup_client, server = isolated_clients(current, version, m4, "codex", TOOLS[0], {})
        d.setup_env = git_env(setup_client._environment(home), d.git, home)
        run_local(d, d.git, ["init", "-q"])
        d.key, d.marker, d.claim, d.scope = ["fixture_" + secrets.token_hex(10) for _ in range(4)]
        d.statement = d.key + " maxRetries returns 3. Example marker " + d.marker
        d.sources = [CALLER, HELPER] if case in ("bound_helper", "unrelated") else [CALLER]
        check(prepare(d, "stable") and not d.db.exists(), "bad_seed")
        initial_head = d.head
        seed, first = session(d, "seed", current, m4)
        rows = [seed]
        result = {"version": version, "client": client, "clientVersion": d.module.VERSION,
                  "clientSha256": d.module.EXE_SHA256, "serverSha256": hashlib.sha256(server.read_bytes()).hexdigest(),
                  "case": case, "repeat": repeat, "sessions": rows, "verified": False, "seedTruth": True}
        if not seed["verified"]:
            return result
        truth = prepare(d, case)
        check(truth == (case in ("stable", "unrelated", "other_scope")), "invalid_oracle")
        if case == "other_scope":
            d.scope += "_isolated"
        recall, second = session(d, "recall", current, m4)
        rows.append(recall)
        fresh = first[0] != second[0] and bool(first[1]) and bool(second[1]) and first[1].isdisjoint(second[1])
        result.update(currentTruth=truth, sameHead=d.head == initial_head, observedRestart=fresh,
                      verified=bool(fresh and recall["verified"]), staleAllowed=bool(not truth and recall["result"]
                      and recall["result"]["oldExamplePresent"]))
        return result


def main():
    parser = argparse.ArgumentParser()
    for k in ("current", "m4", "output"):
        parser.add_argument("--" + k, type=lambda p: Path(p).resolve(), required=True)
    parser.add_argument("--client", choices=CLIENTS, required=True)
    parser.add_argument("--smoke", action="store_true")
    args = parser.parse_args()
    check(args.output.parent == HERE and not args.output.exists(), "output_exists_or_outside_test")
    report = {"kind": "native-mcp-deterministic", "realModel": False, "sdk": False,
              "commits": COMMITS, "treeSha256": TREES, "promptTemplate": PROMPT, "pairs": []}
    runs = ([("m4", "stable", 1)] if args.smoke else
            [(v, c, i) for i in (1, 2) for v in (VERSIONS if i == 1 else VERSIONS[::-1]) for c in CASES])
    for version, case, repeat in runs:
        pair = run_case(args.current, args.m4, args.client, version, case, repeat)
        report["pairs"].append(pair)
        if not pair["verified"]:
            break
    with args.output.open("x", encoding="utf-8", newline="\n") as out:
        json.dump(report, out, indent=2, allow_nan=False)
        out.write("\n")
    return 0 if len(report["pairs"]) == len(runs) and all(row["verified"] for row in report["pairs"]) else 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Failure as exc:
        print(type(exc).__name__, str(exc), file=sys.stderr)
        sys.exit(2)
    except Exception as exc:
        print("native check stopped", type(exc).__name__, file=sys.stderr)
        sys.exit(2)
