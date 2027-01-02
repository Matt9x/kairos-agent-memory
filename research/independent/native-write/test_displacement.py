"""Offline synthetic evidence tests. No native client, Git, Node, listener or model."""
from copy import deepcopy
import importlib.util
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("displacement", HERE / "displacement.py")
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


def keys(value):
    for item in value if isinstance(value, list) else value.values() if isinstance(value, dict) else []:
        yield from keys(item)
    if isinstance(value, dict):
        yield from value


def fixture():
    d = SimpleNamespace(key="key", claim="one", scope="local", marker="old-marker", head="abc1234",
                        sources=[m.CALLER, m.METHOD], driver=SimpleNamespace(keys=keys),
                        tool=m.TOOLS[0], wire_protected=False, statement="key maxRetries returns 3 old-marker")
    refs = [dict(sourceId=s, sourceDigest="a" * 64, sourceVersion="git:" + d.head) for s in d.sources]
    seed = dict(ok=True, claimId=d.claim, status="confirmed", policy="grounded", eligible=True,
                blockers=[], nextActions=[], statement=d.statement, sources=refs)
    sync = dict(scannedFiles=1, trackedSources=2, updatedSources=0, removedSources=0, durationMs=1.2,
                skippedSources=2, head=d.head, workspaceDirty=False, traceEvents=2, driftedClaimIds=[])
    obs = dict(basis="workspace_sync", checkedAt="2026-12-01T00:00:00.000Z", lastSyncAt="2026-12-01T00:00:00.000Z")
    recall = dict(ok=True, query=d.key, limit=10, scopeId=d.scope, syncSummary=sync,
                  observation=obs, hits=[], staleHints=[], nextActions=[])
    return d, seed, recall


def synthetic_report(status):
    data = deepcopy(m.header()) | {"pairs": []}
    for n, (version, client, case) in enumerate(m.matrix()):
        codex = client == "codex"
        hit, blocked = status == "hit", status == "blocked"
        sessions = []
        for i, tool in enumerate(m.TOOLS):
            summary = dict(exit=0, ms=10, completed=True, calls=[tool], steps=2, errors=[], timeout=False,
                           stderr_bytes=0, stdout_bytes=100)
            if codex:
                summary["warnings"] = 2
            result = dict(payloadSha256=m.digest(f"{n}-{i}".encode()), nativeTimingHeader=codex, matchingCopies=1)
            if i:
                result.update(status=status, hits=int(hit), hints=int(blocked), oldExamplePresent=hit,
                              blockers=[[1, "source-invalidated"]] if blocked else [], headMatches=True, syncMs=1,
                              updated=0, removed=int(blocked), drifted=int(blocked))
            else:
                result.update(stored=True, boundSources=2, statementEcho=True)
            sessions.append(dict(phase=("seed", "recall")[i], tool=tool, allowed=[tool if codex else "kairos_" + tool],
                                 startupMs=1, clientMs=10, summary=summary, reason=None, verified=True,
                                 result=result, http=[dict(inputBytes=20, responseBytes=10) for _ in range(2)],
                                 eventMatchesWire=True, processes=dict(observedCli=True, cliExited=True,
                                 observedNodeChildren=1, nodeChildrenExited=True)))
        v, sha = m.CLIENTS[client]
        data["pairs"].append(dict(version=version, client=client, case=case, clientVersion=v, clientSha256=sha,
                                   serverSha256=m.SERVER, initial=3, current=m.CASES[case][3], headChanged=True,
                                   observedRestart=True, singleReceiptSha256=m.digest(str(n).encode()), sessions=sessions))
    return data


class DisplacementTests(unittest.TestCase):
    def test_five_fixed_sources(self):
        calls = []

        def local(d, binary, args, stdin=b""):
            if binary == "node":
                calls.append(stdin)
                return (b"3", b"5", b"3", b"5", b"3")[len(calls) - 1]
            return b"a1b2c3d"

        with TemporaryDirectory(dir=HERE) as folder:
            d = SimpleNamespace(repo=Path(folder), git="git", node="node")
            for i in range(5):
                m.prepare(SimpleNamespace(run_local=local), d, i)
        self.assertEqual(calls, [program + b"process.stdout.write(String(maxRetries()));" for program in m.JS])

    def test_payload_and_scope(self):
        d, seed, recall = fixture()
        self.assertTrue(m.inspect_payload(d, seed)["stored"])
        with self.assertRaises(ValueError):
            m.inspect_payload(d, seed | {"sources": seed["sources"][::-1]})
        d.tool = m.TOOLS[1]
        self.assertEqual(m.inspect_payload(d, recall)["status"], "miss")
        hit = dict(scopeId=d.scope, claimId=d.claim, statement=d.statement, sources=d.refs, sourceDigest="a" * 64,
                   sourceVersion="multi:abc", method="lexical", eligibilityReasons=[])
        self.assertEqual(m.inspect_payload(d, recall | {"hits": [hit]})["status"], "hit")
        hint = dict(claimId=d.claim, status="confirmed", blockers=[dict(sourceId=m.METHOD, code="source-invalidated")])
        blocked = recall | {"staleHints": [hint]}
        self.assertEqual(m.inspect_payload(d, blocked)["blockers"], [[1, "source-invalidated"]])
        for bad in [dict(scopeId="foreign"), dict(query="different"), dict(hits=[hit]), dict(staleHints=[hint, hint]),
                    dict(nextActions=[dict(message=d.marker)]), dict(nextActions=[dict(statement="hidden")]),
                    dict(nextActions=[dict(arguments=dict(claimId="other"))]), dict(nextActions=[dict(content="x")]),
                    dict(syncSummary=recall["syncSummary"] | {"head": "wrong"}),
                    dict(staleHints=[hint | {"blockers": [dict(sourceId=m.VAR, code="source-invalidated")]}])]:
            with self.assertRaises(ValueError):
                m.inspect_payload(d, blocked | bad)
        d.wire_protected = True
        with self.assertRaises(ValueError):
            m.inspect_payload(d, blocked)

    def test_native_event_and_arguments(self):
        d, _, _ = fixture()
        d.record, d.tool, d.arguments = {"hits": 0}, m.TOOLS[1], dict(query=d.key, autoSync=True)
        for d.codex in (True, False):
            args = d.arguments.copy()
            event = (dict(type="item.completed", item=dict(type="mcp_tool_call", server="kairos", tool=d.tool, arguments=args))
                     if d.codex else dict(type="tool_use", part=dict(tool="kairos_" + d.tool, state=dict(input=args))))
            m.inspect_events(d, json.dumps(event).encode(), b"")
            with self.assertRaises(ValueError):
                m.inspect_events(d, json.dumps(event).encode(), d.marker.encode())
            args["extra"] = True
            with self.assertRaises(ValueError):
                m.inspect_events(d, json.dumps(event).encode(), b"")
        with self.assertRaises(ValueError):
            m.decode('{"x":true,"x":false}')

    def test_single_receipt(self):
        d, seed, _ = fixture()
        m.inspect_payload(d, seed)
        with TemporaryDirectory(dir=HERE) as folder:
            d.root = Path(folder).resolve()
            d.db = d.root / "state/store.db"
            d.db.parent.mkdir()
            db = sqlite3.connect(d.db)
            try:
                db.executescript("""CREATE TABLE scopes(id,state); CREATE TABLE claims(scope_id,id,status,statement,source_refs_json);
                    CREATE TABLE commands(scope_id,id,result); CREATE TABLE receipts(id); CREATE TABLE claim_reviews(id);
                    CREATE TABLE sources(scope_id,id,source_version,source_digest,invalidated_at);""")
                db.execute("INSERT INTO scopes VALUES (?, 'active')", (d.scope,))
                db.execute("INSERT INTO claims VALUES (?,?,'confirmed',?,?)", (d.scope, d.claim, d.statement, json.dumps(d.refs)))
                cmd = dict(scopeId=d.scope, claimId=d.claim, commandId="op", statement=d.statement, kind="propose_claim",
                           now="2026-12-01T00:00:00.000Z", sourceVersion="multi:abc", sourceDigest="c" * 64,
                           sources=d.refs, confirmationPolicy="grounded")
                db.execute("INSERT INTO commands VALUES (?,'op',?)", (d.scope, json.dumps(dict(command=cmd, status="persisted"))))
                for r in d.refs:
                    db.execute("INSERT INTO sources VALUES (?,?,?,?,NULL)", (d.scope, r["sourceId"], r["sourceVersion"], r["sourceDigest"]))
                db.commit()
                self.assertEqual(len(m.inspect_store(d)), 64)
                db.execute("INSERT INTO commands SELECT * FROM commands")
                db.commit()
                with self.assertRaises(ValueError):
                    m.inspect_store(d)
            finally:
                db.close()

    def test_read_only_verifier_does_not_assume_results(self):
        with patch.object(m, "private_driver", side_effect=AssertionError):
            for status in ("hit", "blocked", "miss"):
                result = m.verify(synthetic_report(status))
                self.assertEqual(result["coldSessions"], 24)
                for version in ("v5", "v6"):
                    self.assertEqual(result["versions"][version][status], 6)

    def test_verify_cli(self):
        with TemporaryDirectory(dir=HERE) as folder, patch.object(m, "private_driver", side_effect=AssertionError):
            path = Path(folder) / "synthetic.json"
            payload = json.dumps(synthetic_report("miss")).encode()
            path.write_bytes(payload)
            with patch.object(m.sys, "argv", ["displacement.py", "--verify", str(path)]):
                self.assertEqual(m.main()["pairs"], 12)
            self.assertEqual(path.read_bytes(), payload)
            self.assertEqual(list(path.parent.iterdir()), [path])

    def test_reject_corrupt_or_partial_report(self):
        clean = synthetic_report("blocked")
        for edit in (lambda data, p, r: data["pairs"].pop(), lambda data, p, r: data["pins"]["v6"].reverse(),
                     lambda data, p, r: p.update(observedRestart=False), lambda data, p, r: p.update(extra=True),
                     lambda data, p, r: r.update(eventMatchesWire=False), lambda data, p, r: r.update(allowed=["other"]),
                     lambda data, p, r: r["result"].update(oldExamplePresent=True), lambda data, p, r: r["http"].pop(),
                     lambda data, p, r: r["result"].update(payloadSha256=p["sessions"][0]["result"]["payloadSha256"]),
                     lambda data, p, r: r["summary"].update(calls=m.TOOLS), lambda data, p, r: r["processes"].update(observedNodeChildren=True)):
            data = deepcopy(clean)
            pair = data["pairs"][0]
            edit(data, pair, pair["sessions"][1])
            with self.assertRaises(ValueError):
                m.verify(data)


if __name__ == "__main__":
    unittest.main()
