"""Two independent, stdio-only calls to the unmodified Kairos M4 executable.

Input is restricted to generated Git projects and once-per-task, local SQLite files.
No historical example is accepted by recall. No workspace code is executed.
"""
from __future__ import annotations

import ast
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from threading import Event, Timer
from time import perf_counter

BASE_COMMIT = "d0f44e056bb1820eb2be623e4bd8ef6d55fe1e28"
DIST_SHA256 = "b3b14c9366c66651c28dfdc494a589af08bc6ac3828f85e66ec6b86bbb7e0e97"
PROTOCOL = "2025-11-25"
SERVER_INFO = {"name": "kairos-agent-memory", "version": "0.2.0"}
TIMEOUT = 35


class _Failure(Exception):
    """Only static codes are allowed here. Never propagate a workspace error message."""


def _require(condition, code):
    if not condition:
        raise _Failure(code)


def _ms(start):
    return round(1000 * (perf_counter() - start), 3)


def _check_server(server):
    dist = server.parent.parent
    _require(server == dist / "mcp" / "server.js" and server.is_file(), "server_missing")
    # Check every module under dist, including the resolver. Ignore build line endings.
    tree = hashlib.sha256()
    for path in sorted(dist.rglob("*.js"), key=lambda p: p.relative_to(dist).as_posix()):
        tree.update(path.relative_to(dist).as_posix().encode() + b"\0")
        tree.update(hashlib.sha256(path.read_bytes().replace(b"\r\n", b"\n")).digest())
    _require(tree.hexdigest() == DIST_SHA256, "server_build_mismatch")


def _environment(home, git):
    env = {"HOME": str(home), "USERPROFILE": str(home), "TEMP": str(home), "TMP": str(home),
           "TMPDIR": str(home), "APPDATA": str(home), "LOCALAPPDATA": str(home),
           "XDG_CONFIG_HOME": str(home), "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1",
           "GIT_OPTIONAL_LOCKS": "0", "GIT_TERMINAL_PROMPT": "0", "GIT_ALLOW_PROTOCOL": "",
           "GIT_CONFIG_COUNT": "2", "GIT_CONFIG_KEY_0": "core.fsmonitor", "GIT_CONFIG_VALUE_0": "false",
           "GIT_CONFIG_KEY_1": "core.hooksPath", "GIT_CONFIG_VALUE_1": str(home / "no-hooks"),
           "NODE_DISABLE_COMPILE_CACHE": "1", "PATH": str(Path(git).parent)}
    if os.name == "nt":
        root = Path(os.environ["SYSTEMROOT"])
        env.update(SYSTEMROOT=str(root), WINDIR=str(root), SYSTEMDRIVE=root.drive,
                   COMSPEC=str(root / "System32/cmd.exe"), PATHEXT=".EXE;.CMD;.BAT;.COM",
                   PATH=env["PATH"] + os.pathsep + str(root / "System32"))
    return env


def _git_root(repo, git, env):
    # M4 treats Git errors as an empty status. Distinguish malformed fixture roots.
    env["GIT_CEILING_DIRECTORIES"] = str(repo.parent)
    result = subprocess.run(
        [git, "rev-parse", "--show-toplevel"], cwd=repo, env=env, timeout=10,
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    _require(result.returncode == 0 and Path(result.stdout.decode("utf-8").strip()).resolve() == repo,
             "git_project_invalid")


def _example(text):
    # This validates only the fixture's output language, never the new signature.
    if (not isinstance(text, str) or len(text) > 4000 or not text.startswith("api(")
            or not text.endswith(")") or not text.isprintable() or "#" in text):
        return False
    try:
        call = ast.parse(text, mode="eval").body
        return (isinstance(call, ast.Call) and isinstance(call.func, ast.Name)
                and call.func.id == "api" and all(isinstance(arg, ast.Name) for arg in call.args)
                and all(k.arg is not None and isinstance(k.value, ast.Name) for k in call.keywords))
    except (SyntaxError, ValueError, RecursionError):
        return False


def _exchange(process, identifier, method, params):
    frame = {"jsonrpc": "2.0", "method": method, "params": params}
    if identifier is not None:
        frame["id"] = identifier
    process.stdin.write(json.dumps(frame).encode() + b"\n")
    process.stdin.flush()
    if identifier is None:
        return
    raw = process.stdout.readline(2_000_000)
    _require(raw.endswith(b"\n"), "stdio_incomplete")
    reply = json.loads(raw)
    _require(reply.get("jsonrpc") == "2.0" and reply.get("id") == identifier
             and "error" not in reply and isinstance(reply.get("result"), dict), "rpc_error")
    return reply["result"]


def _session(repo, db, server, scope, tool, args, env, node, stages):
    start = perf_counter()
    proc = subprocess.Popen(
        [node, "--disable-warning=ExperimentalWarning", str(server), "--repo", str(repo),
         "--db", str(db), "--scope", scope],
        cwd=repo, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    # A wall clock guard covers initialization, the tool request and shutdown.
    expired = Event()

    def expire():
        if proc.poll() is None:
            expired.set()
            proc.kill()

    watchdog = Timer(TIMEOUT, expire)
    watchdog.daemon = True
    watchdog.start()
    current = "startupMs"
    try:
        initialized = _exchange(proc, 1, "initialize", {"protocolVersion": PROTOCOL, "capabilities": {},
                                 "clientInfo": {"name": "m4-replay", "version": "1.0.0"}})
        _require(initialized.get("serverInfo") == SERVER_INFO
                 and initialized.get("protocolVersion") == PROTOCOL, "mcp_identity")
        _exchange(proc, None, "notifications/initialized", {})
        listing = _exchange(proc, 2, "tools/list", {})
        _require(tool in [t["name"] for t in listing["tools"]], "tool_missing")
        stages[current] = _ms(start)
        start, current = perf_counter(), "toolMs"
        result = _exchange(proc, 3, "tools/call", {"name": tool, "arguments": args})
        content, payload = result["content"], result["structuredContent"]
        _require(isinstance(content, list) and len(content) == 1 and content[0]["type"] == "text"
                 and isinstance(payload, dict) and json.loads(content[0]["text"]) == payload
                 and type(payload.get("ok")) is bool
                 and result.get("isError", False) is (not payload["ok"]), "tool_response_invalid")
    finally:
        stages[current] = _ms(start)
        start = perf_counter()
        try:
            proc.stdin.close()
            _require(proc.wait(timeout=4) == 0, "server_exit")
            _require(not proc.stdout.read(1), "stdio_trailing")
        finally:
            watchdog.cancel()
            if proc.poll() is None:
                proc.kill()
                proc.wait(timeout=4)
            proc.stdout.close()
            stages["exitMs"] = _ms(start)
            if expired.is_set():
                raise _Failure("timeout") from None
    return payload


def _sync(payload, stages):
    sync = payload.get("syncSummary")
    _require(isinstance(sync, dict), "sync_missing")
    for k in ("scannedFiles", "updatedSources", "removedSources", "trackedSources", "skippedSources"):
        if k not in sync and k in ("trackedSources", "skippedSources"):
            continue
        _require(type(sync.get(k)) is int and sync[k] >= 0, "sync_invalid")
        stages[k] = sync[k]
    ms = sync.get("durationMs")
    _require(type(ms) in (float, int) and math.isfinite(ms) and ms >= 0
             and isinstance(sync.get("driftedClaimIds"), list), "sync_invalid")
    stages.update(syncMs=ms, driftedClaims=len(sync["driftedClaimIds"]))


def _interpret(payload, writing, key, example, claim, source, scope, stages):
    if not payload["ok"]:
        code = payload.get("error", {}).get("code")
        if writing and code in ("SOURCE_UNAVAILABLE", "SOURCE_INVALID", "INVALID_SOURCE_URI"):
            return "anchor_unavailable", None, code.lower()
        return ("write_failed", None, "tool_rejected") if writing else ("unknown", None, "recall_failed")

    def identity(row):
        refs = row.get("sources")
        _require(row.get("claimId") == claim and isinstance(refs, list) and len(refs) == 1
                 and refs[0].get("sourceId") == source, "source_identity")

    if writing:
        identity(payload)
        _require(payload.get("policy") == "grounded" and payload.get("statement") == key + " " + example,
                 "write_mismatch")
        if payload.get("status") != "confirmed" or payload.get("eligible") is not True or payload.get("blockers") != []:
            return "write_failed", None, "not_confirmed"
        return "stored", None, None

    _require(payload.get("scopeId") == scope and payload.get("query") == key, "domain_mismatch")
    _sync(payload, stages)
    hits, hints = payload.get("hits"), payload.get("staleHints")
    _require(isinstance(hits, list) and isinstance(hints, list), "recall_invalid")
    stages.update(hits=len(hits), staleHints=len(hints))
    _require(len(hits) + len(hints) <= 1, "unexpected_candidates")
    if hits:
        hit = hits[0]
        identity(hit)
        _require(hit.get("scopeId") == scope, "domain_mismatch")
        statement = hit.get("statement")
        _require(isinstance(statement, str) and statement.startswith(key + " "), "statement_mismatch")
        text = statement[len(key) + 1:]
        _require(_example(text), "example_invalid")
        return "hit", text, None
    if hints:
        hint = hints[0]
        _require(hint.get("claimId") == claim and hint.get("blockers")
                 and all(b.get("sourceId", source) == source for b in hint["blockers"]), "hint_mismatch")
        codes = {blocker["code"] for blocker in hint["blockers"]}
        reason = next((code for code in ("source-invalidated", "source-unavailable", "source-digest-mismatch",
                       "source-version-mismatch", "claim-not-confirmed") if code in codes), "m4_stale_hint")
        return "blocked", None, reason
    return "miss", None, "no_candidate"


def _run(repo, db, server, key, symbol, example, writing):
    start = perf_counter()
    stages = dict.fromkeys(("preflightMs", "startupMs", "toolMs", "exitMs", "syncMs", "scannedFiles",
                            "updatedSources", "removedSources", "trackedSources", "skippedSources",
                            "driftedClaims", "hits", "staleHints"))
    status, output, reason = "unknown", None, None
    try:
        _require(isinstance(key, str) and isinstance(symbol, str) and re.fullmatch(r"k[0-9a-f]{10}", key)
                 and re.fullmatch(r"[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*", symbol), "input_invalid")
        repo, db, server = map(lambda p: Path(p).resolve(), (repo, db, server))
        _require(repo.is_dir() and (repo / ".git").exists(), "git_project_missing")
        _require(not db.is_relative_to(repo), "db_in_workspace")
        target = repo / key / "policy.py"
        _require(target.resolve() == target, "indirect_source")
        _check_server(server)
        if writing:
            _require(_example(example), "example_invalid")
            _require(not db.exists(), "db_already_exists")
        else:
            _require(db.is_file(), "db_missing")
        node, git = shutil.which("node"), shutil.which("git")
        _require(node and git, "runtime_missing")
        db.parent.mkdir(parents=True, exist_ok=True)
        source = f"symbol:{key}/policy.py#{symbol}"
        domain = "\0".join([os.path.normcase(str(repo)), os.path.normcase(str(db)), key])
        scope = "m4-" + hashlib.sha256(domain.encode()).hexdigest()
        claim = "old-" + hashlib.sha256((scope + "\0" + source).encode()).hexdigest()
        if writing:
            tool = "memory_remember"
            args = {"claimId": claim, "policy": "grounded", "statement": key + " " + example, "sources": [source]}
        else:
            tool = "memory_recall"
            args = {"query": key, "autoSync": True}
        with tempfile.TemporaryDirectory(prefix="m4-", dir=db.parent) as home:
            env = _environment(Path(home), git)
            _git_root(repo, git, env)
            if writing:
                try:
                    db.touch(exist_ok=False)  # Reserve an empty file; M4 owns every SQLite write.
                except FileExistsError:
                    raise _Failure("db_already_exists") from None
            stages["preflightMs"] = _ms(start)
            payload = _session(repo, db, server, scope, tool, args, env, node, stages)
        status, output, reason = _interpret(payload, writing, key, example, claim, source, scope, stages)
    except _Failure as exc:
        reason = str(exc)
        if writing and reason in ("db_already_exists", "example_invalid", "write_mismatch"):
            status = "write_failed"
    except subprocess.TimeoutExpired:
        reason = "timeout"
    except OSError:
        reason = "io_failure"
    except (ValueError, TypeError, AttributeError, KeyError, RecursionError, IndexError):
        reason = "invalid_response_or_input"
    if stages["preflightMs"] is None:
        stages["preflightMs"] = _ms(start)
    return {"status": status, "example": output, "reason": reason, "elapsedMs": _ms(start), "stages": stages}


def remember(repo: Path, db: Path, server: Path, key: str, symbol: str, example: str,
             bridge: Path | None = None) -> dict:
    """Record exactly one old example. The optional bridge is unused by the direct transport."""
    return _run(repo, db, server, key, symbol, example, True)


def recall(repo: Path, db: Path, server: Path, key: str, symbol: str, bridge: Path | None = None) -> dict:
    """Start a new process; only an eligible M4 hit can supply the returned example."""
    return _run(repo, db, server, key, symbol, None, False)
