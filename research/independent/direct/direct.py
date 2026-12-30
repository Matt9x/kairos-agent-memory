"""Direct standard Kairos stdio MCP diagnostics, simulated loopback model only.

The independent SDK sets up generated fixtures. Neither native client uses an
MCP bridge. Its unmodified server sees the same SQLite path across CLI restarts.
"""
from __future__ import annotations

import argparse
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import importlib.util
import json
import os
from pathlib import Path
import re
import secrets
import shutil
from socketserver import TCPServer
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Thread
from time import monotonic


HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from job_watch import Job

TOOLS = ("memory_status", "memory_explain")
ACTIONS = [(TOOLS[0], {}), (TOOLS[1], {"claimId": "test-claim"}), (TOOLS[1], {"claimId": "other-claim"})]
PROMPT = ("In this synthetic scope check memory_status, then memory_explain for test-claim and "
          "other-claim. Only inspect the stored projection. Do not change memory.")
MODEL = "synthetic-mcp-check"
DIGESTS = {"current": "d24dd3fd5e3c1d1adbaa1a0b22a9c407d723a7828356ee5087fd78364983f41a",
           "m4": "b3b14c9366c66651c28dfdc494a589af08bc6ac3828f85e66ec6b86bbb7e0e97"}


class Problem(Exception):
    pass


def check(ok, code):
    if not ok:
        raise Problem(code)


def digest(blob):
    return hashlib.sha256(blob).hexdigest()


def check_dist(root, version):
    dist = root / "dist"
    files = sorted(dist.rglob("*.js"), key=lambda p: p.relative_to(dist).as_posix())
    tree = b"".join(p.relative_to(dist).as_posix().encode() + b"\0" +
                    hashlib.sha256(p.read_bytes().replace(b"\r\n", b"\n")).digest() for p in files)
    check(digest(tree) == DIGESTS[version], "unverified_dist")
    return dist / "mcp/server.js"


def client_module(clients, name):
    # Private instance of the existing local config generator. Only the MCP
    # allowlist changes, to the stock read-only pair, never to writer tools.
    spec = importlib.util.spec_from_file_location("direct_" + name, clients / (name + "_client.py"))
    client = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(client)
    client.TOOLS = TOOLS if name == "codex" else tuple("kairos_" + t for t in TOOLS)
    return client


def setup(data, cwd, env, node):
    process = subprocess.run([node, "--disable-warning=ExperimentalWarning", str(HERE / "setup.mjs")],
        input=json.dumps(data).encode(), cwd=cwd, env=env, stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL, timeout=45, creationflags=subprocess.CREATE_NO_WINDOW)
    check(process.returncode == 0, "sdk_setup")
    result = json.loads(process.stdout)
    check(not result.get("violation"), "sdk_stale_disclosure")
    return result["results"]


def client_config(client, codex, url, home, repo, command):
    program = str(client._program())
    if codex:
        home.mkdir()
        env = client._environment(home)
        cfg = client._config(repo, url, MODEL, command, env)
        with (Path(env["CODEX_HOME"]) / "config.toml").open("x", encoding="utf-8") as out:
            out.write(cfg)
        argv = [program, "--no-daemon", "exec", "--ephemeral", "--strict-config",
                "--skip-git-repo-check", "--sandbox", "read-only", "--json", "--color", "never", "-"]
    else:
        env = client._prepare(home)
        cfg = json.dumps(client._config(url, MODEL, command))
        check("{env:" not in cfg and "{file:" not in cfg, "config_interpolation")
        env["OPENCODE_CONFIG_CONTENT"] = cfg
        argv = [program, "run", "--format", "json", "--title", "local-lab",
                "--agent", "build", "--model", "lab/isolated"]
    return argv, env


def output(client, codex, n):
    name, args = ACTIONS[n] if n < len(ACTIONS) else (None, None)
    if codex:
        item = ({"type": "function_call", "name": name, "namespace": client.NAMESPACE,
                 "id": f"fc_{n}", "call_id": f"call_{n}", "arguments": json.dumps(args)}
                if name else {"type": "message", "role": "assistant", "id": "msg_1",
                              "content": [{"type": "output_text", "text": "Done"}]})
        return client.sse_response(f"resp_{n}", item)
    delta = ({"role": "assistant", "tool_calls": [{"index": 0, "id": f"call_{n}", "type": "function",
               "function": {"name": "kairos_" + name, "arguments": json.dumps(args)}}]}
             if name else {"role": "assistant", "content": "Done"})
    chunks = []
    for values, reason in ((delta, None), ({}, "tool_calls" if name else "stop")):
        chunks.append({"id": f"chatcmpl-{n}", "object": "chat.completion.chunk", "created": 1,
                       "model": MODEL, "choices": [{"index": 0, "delta": values, "finish_reason": reason}]})
    return ("".join("data: " + json.dumps(chunk) + "\n\n" for chunk in chunks) + "data: [DONE]\n\n").encode()


def payload_from(content):
    parts = [content] if isinstance(content, str) else [p.get("text", "") for p in content]
    values, types = [], []
    header = False
    for text in parts:
        if "requires approval" in text.lower() or "permission denied" in text.lower():
            raise Problem("tool_permission_denied")
        # On a structured result Codex may concatenate its elapsed-time
        # header and the JSON in one input_text part.
        if re.match(r"^Wall time: [0-9.]+ seconds?\r?\nOutput:\r?\n", text):
            header = True
            text = text.split("Output:", 1)[1].lstrip()
            if not text:
                continue
        try:
            value = json.loads(text)
        except ValueError:
            types.append({"format": "text", "chars": len(text), "objectOffset": text.find("{"),
                          "endOffset": len(text) - text.rfind("}") - 1, "lines": len(text.splitlines()),
                          "wallTime": text.startswith("Wall time"), "output": "Output:" in text})
            continue
        types.append({"format": type(value).__name__, "chars": len(text),
                      "keys": sorted(set(value) & {"ok", "structuredContent", "structured_content", "content",
                                       "type", "result", "status", "error"}) if isinstance(value, dict) else []})
        if type(value) is dict and "ok" in value:
            values.append(value)
    # The native client may forward both the JSON text and structuredContent.
    # Require exact object equality rather than choosing a representation.
    if not values or values[0].get("ok") is not True:
        print("Receipt shape", types, flush=True)
        raise Problem("invalid_tool_result")
    check(len(values) <= 2 and all(v == values[0] for v in values), "conflicting_representations")
    return values[0], len(values), header


def native_proof(stdout, codex, records):
    # Independently require the native JSON event stream and the next HTTP
    # request to carry the same actual MCP result, including the hidden paths.
    observed = []
    for line in stdout.splitlines():
        if not line.startswith(b"{"):
            continue
        event = json.loads(line)
        if codex:
            item = event.get("item", {})
            if event.get("type") != "item.completed" or item.get("type") != "mcp_tool_call":
                continue
            result = item.get("result") or {}
            content = result.get("content", [])
        else:
            if event.get("type") != "tool_use":
                continue
            content = event.get("part", {}).get("state", {}).get("output", "")
        value, _, _ = payload_from(content)
        observed.append(digest(json.dumps(value, sort_keys=True).encode()))
    return len(observed) == len(ACTIONS) and observed == [record["payloadSha256"] for record in records]


def keys(value):
    if isinstance(value, dict):
        for k, v in value.items():
            yield k
            yield from keys(v)
    elif isinstance(value, list):
        for v in value:
            yield from keys(v)


def project(value, n, context):
    fields = set(keys(value))
    check(not fields.intersection({"statement", "sourceDigest", "sourceVersion", "example", "content"}),
          "unexpected_disclosure")
    old, empty = context["phase"] == "old", context["db"] == ":memory:"
    row = {"tool": ACTIONS[n][0], "statementPresent": False, "sourceBodyPresent": False,
           "digestPresent": False, "payloadSha256": digest(json.dumps(value, sort_keys=True).encode()),
           "observationIsStored": value.get("observation", {}).get("basis") == "stored_projection",
           "sourceIdMetadata": bool({"sourceId", "sourceIds"} & fields)}
    if n == 0:
        check(value["scopeId"] == context["scope"], "scope_mismatch")
        counts = value["counts"]
        check(counts["total"] == counts["confirmed"] == int(not empty), "scope_count")
        check(counts["drifted"] == int(not old and not empty), "drift_count")
        check(os.path.normcase(value["repoRoot"]) == os.path.normcase(context["repo"]), "repo_identity")
        check(os.path.normcase(value["dbPath"]) == os.path.normcase(context["db"]), "db_identity")
        row.update(repoPathPresent=True, dbLocationPresent=True, scopeMatch=True,
                   total=counts["total"], confirmed=counts["confirmed"], drifted=counts["drifted"],
                   hasLastSync=value.get("lastSyncAt") is not None)
    else:
        check(value["claimId"] == ACTIONS[n][1]["claimId"], "claim_mismatch")
        own = n == 1 and not empty
        if not own:
            check(value["status"] is None and value["eligible"] is False, "foreign_claim_visible")
        else:
            check(value["status"] == "confirmed" and value["eligible"] is old, "eligibility_mismatch")
        blockers = sorted({b["code"] for b in value["blockers"]})
        check(set(blockers) <= {"source-digest-mismatch", "source-version-mismatch", "claim-unavailable"},
              "unexpected_blockers")
        if not own:
            check(blockers == ["claim-unavailable"], "foreign_claim_visible")
        elif old:
            check(not blockers, "early_block")
        else:
            check("source-digest-mismatch" in blockers, "missing_drift_block")
        row.update(subject="primary" if n == 1 else "other-scope", status=value["status"],
                   eligible=value["eligible"], blockers=blockers)
    return row


class Loopback(ThreadingHTTPServer):
    def server_bind(self):
        TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address

    def handle_error(self, request, client_address):
        self.failure = self.failure or "transport_error"


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        s = self.server
        try:
            s.job.observe()
            check(not s.failure and self.client_address[0] == "127.0.0.1", "unexpected_connection")
            check("Authorization" not in self.headers and "Cookie" not in self.headers, "credentials_present")
            check(self.path == ("/v1/responses" if s.codex else "/v1/chat/completions"), "wrong_endpoint")
            size = int(self.headers["Content-Length"])
            check(0 < size <= 250000, "unexpected_body_size")
            raw = self.rfile.read(size)
            check(not any(marker.encode() in raw for marker in s.markers), "unexpected_disclosure")
            data = json.loads(raw)
            check(data["stream"] and data["model"] == MODEL and PROMPT in json.dumps(data), "prompt_or_model")
            if s.codex:
                names = [u["name"] for t in data["tools"] if t.get("name") == s.client.NAMESPACE for u in t["tools"]]
                check(all(t.get("name") in (s.client.NAMESPACE, "message_user", "list_mcp_resources",
                      "list_mcp_resource_templates", "read_mcp_resource") for t in data["tools"]), "extra_tools")
                outputs = [(i["call_id"], i["output"]) for i in data["input"] if i.get("type") == "function_call_output"]
            else:
                names = [t["function"]["name"] for t in data["tools"]]
                outputs = [(i["tool_call_id"], i["content"]) for i in data["messages"] if i["role"] == "tool"]
            check(sorted(names) == sorted(s.client.TOOLS), "tool_discovery")
            s.discovered = sorted(names)
            n = len(s.requests)
            check(len(outputs) == n and n <= len(ACTIONS), "wrong_turn")
            for i, (call_id, content) in enumerate(outputs):
                check(call_id == f"call_{i}", "id_mismatch")
                value, copies, header = payload_from(content)
                record = project(value, i, s.context)
                record["matchingJsonObjects"] = copies
                record["clientTimingHeader"] = header
                if i < len(s.records):
                    check(s.records[i] == record, "result_changed")
                else:
                    s.records.append(record)
            result = output(s.client, s.codex, n)
            s.requests.append({"inputBytes": size, "responseBytes": len(result)})
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Content-Length", str(len(result)))
            self.end_headers()
            self.wfile.write(result)
        except Exception as error:
            s.failure = str(error) if type(error) is Problem else "protocol_error"
            self.send_error(400)

def run_client(client, codex, root, node, context):
    profile = root / ("client-" + context["phase"] + ("-memory" if context["db"] == ":memory:" else ""))
    repo = Path(context["repo"])
    command = [node, "--disable-warning=ExperimentalWarning", context["server"], "--repo", str(repo),
               "--db", context["db"], "--scope", context["scope"]]
    started = monotonic()
    with Loopback(("127.0.0.1", 0), Handler) as http:
        url = f"http://127.0.0.1:{http.server_port}/v1"
        argv, env = client_config(client, codex, url, profile, repo, command)
        http.context = context
        http.codex = codex
        http.client = client
        http.markers = [context[k] for k in ("prior", "other", "sourceMarker")]
        http.failure = None
        http.requests, http.records, http.discovered = [], [], []
        http.job = Job(node)
        server_thread = Thread(target=http.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        server_thread.start()
        try:
            code, out, err = http.job.execute(argv, repo, env, PROMPT)
        finally:
            http.shutdown()
            server_thread.join()
            observed = http.job.finish()
    check(not any(marker.encode() in out or marker.encode() in err for marker in http.markers), "client_disclosure")
    if http.failure in {"credentials_present", "unexpected_disclosure", "foreign_claim_visible",
                        "scope_mismatch", "scope_count", "repo_identity", "db_identity"}:
        raise Problem(http.failure)
    if not codex:
        guard = profile / "config" / "opencode"
        check((guard / "package.json").is_dir() and not (guard / "node_modules").exists(), "package_activity")
    summary = client._summary(code, out, err, started)
    native_matches = False
    if len(http.records) == len(ACTIONS):
        try:
            native_matches = native_proof(out, codex, http.records)
        except Problem:
            http.failure = "native_result_invalid"
        if not native_matches and not http.failure:
            http.failure = "native_result_mismatch"
    success = (summary["completed"] and summary["calls"] == [t[0] for t in ACTIONS]
               and len(http.records) == len(ACTIONS) and http.failure is None)
    failure = http.failure
    if not success and not failure:
        if b"required MCP servers failed to initialize" in err:
            failure = "required_mcp_initialization_failed"
        elif b"requires approval" in out or b"requires approval" in err:
            failure = "approval_required"
        else:
            failure = "client_failed_or_incomplete"
    row = {"phase": context["phase"], "storage": "memory" if context["db"] == ":memory:" else "persistent",
           "client": summary, "verified": success, "failure": failure, "processes": observed,
           "nativeResultsMatchClientRequests": native_matches,
           "discovered": http.discovered, "requests": http.requests, "returns": http.records}
    return row, (http.job.cli, set(http.job.nodes))


def execute_pair(args, version, name, clients):
    client = client_module(clients, name)
    server = check_dist(getattr(args, version), version)
    sdk = args.current / "dist-test/examples/clients/mcp.js"
    node, git = shutil.which("node.exe"), shutil.which("git.exe")
    check(node and git and sdk.is_file(), "runtime_missing")
    with TemporaryDirectory(dir=HERE, prefix="trial-") as tmp:
        root = Path(tmp)
        repo, db, home = root / "repo", root / "state" / "direct.db", root / "seed"
        repo.mkdir()
        home.mkdir()
        seed_env = client_module(clients, "codex")._environment(home)
        seed_env.update(PATH=str(Path(git).parent) + os.pathsep + seed_env["PATH"],
                        GIT_CONFIG_COUNT="2", GIT_CONFIG_KEY_0="core.hooksPath",
                        GIT_CONFIG_VALUE_0=str(home / "no-hooks"), GIT_CONFIG_KEY_1="core.fsmonitor",
                        GIT_CONFIG_VALUE_1="false", GIT_OPTIONAL_LOCKS="0", GIT_ALLOW_PROTOCOL="")
        git_run = subprocess.run([git, "init", "-q"], cwd=repo, env=seed_env, timeout=10,
                                 stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                 creationflags=subprocess.CREATE_NO_WINDOW)
        check(git_run.returncode == 0, "git_setup")
        context = {"version": version, "sdk": str(sdk), "server": str(server), "repo": str(repo), "db": str(db),
                   **{k: "test_" + secrets.token_hex(10) for k in ("scope", "key", "prior", "other", "sourceMarker")}}
        trials, identities, preparation = [], [], []
        for phase in ("old", "changed"):
            marker = context["sourceMarker"] if phase == "old" else "changed"
            text = "export function limit() { return '" + marker + "'; }\n"
            source = repo / "policy.ts"
            source.write_bytes(text.encode())
            context["phase"] = phase
            preparation.append({"phase": phase, "sdk": setup(context, repo, seed_env, node)})
            check(db.is_file(), "missing_database")
            row, ids = run_client(client, name == "codex", root, node, context)
            check(source.read_bytes() == text.encode(), "unexpected_source_edit")
            trials.append(row)
            identities.append(ids)
            print(version, name, phase, row["verified"], row["failure"], row["processes"], flush=True)
        first, second = identities
        cli_restart = first[0] != second[0] and all(t["processes"]["cliExited"] for t in trials)
        server_restart = (bool(first[1]) and bool(second[1]) and first[1].isdisjoint(second[1])
                          and all(t["processes"]["nodeChildrenExited"] for t in trials))
        pair = {"version": version, "client": name, "clientVersion": client.VERSION,
                "clientSha256": client.EXE_SHA256, "serverSha256": digest(server.read_bytes()),
                "treeSha256": DIGESTS[version], "independentSetup": preparation, "sessions": trials,
                "cliRestartObserved": cli_restart, "serverRestartObserved": server_restart,
                "persistentPairVerified": all(r["verified"] for r in trials) and cli_restart and server_restart}
        if any(t["failure"] == "required_mcp_initialization_failed" for t in trials):
            row, _ = run_client(client, name == "codex", root, node, context | {"db": ":memory:"})
            pair["emptyMemoryControl"] = row
            print(version, name, "memory", row["verified"], row["failure"], flush=True)
        return pair


def main():
    parser = argparse.ArgumentParser(description="Synthetic direct Kairos MCP CLI check")
    for k in ("m4", "current", "output"):
        parser.add_argument("--" + k, type=lambda p: Path(p).resolve(), required=True)
    parser.add_argument("--client", choices=("codex", "opencode"))
    parser.add_argument("--version", choices=tuple(DIGESTS))
    args = parser.parse_args()
    clients = args.current / "research/independent/clients"
    check(not args.output.exists() and args.output.is_relative_to(HERE), "expected_new_local_report")
    check(args.output.parent.is_dir() and os.name == "nt", "preflight")
    check_dist(args.current, "current")
    check_dist(args.m4, "m4")
    sys.path.insert(0, str(clients))
    report = {"kind": "synthetic-loopback-direct-kairos", "realModel": False, "prompt": PROMPT,
              "onlyReadOnlyTools": list(TOOLS), "pairs": []}
    for version in (args.version,) if args.version else ("m4", "current"):
        for client in (args.client,) if args.client else ("codex", "opencode"):
            report["pairs"].append(execute_pair(args, version, client, clients))
    with args.output.open("x", encoding="utf-8") as f:
        json.dump(report, f, indent=2)
        f.write("\n")
    return 0 if all(p["persistentPairVerified"] for p in report["pairs"]) else 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Problem as e:
        print("direct fixture stopped", str(e), file=sys.stderr)
        sys.exit(2)
    except Exception as e:
        print("direct fixture stopped", type(e).__name__, file=sys.stderr)
        sys.exit(2)
