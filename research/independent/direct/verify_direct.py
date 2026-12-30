"""Check the local redacted evidence. This does not rerun an MCP client."""
from collections import Counter
import json
from pathlib import Path
import re

HERE = Path(__file__).resolve().parent


def check(test):
    if not test:
        raise ValueError("Direct MCP evidence check failed")


def load(filename):
    raw = (HERE / filename).read_text(encoding="utf-8")
    check(not re.search(r"(?i)[a-z]:[\\/]|\bapi\(|test_[0-9a-f]{12}|sourceMarker|Authorization|Cookie|USERPROFILE", raw))
    return json.loads(raw)


def verify():
    count = Counter()
    for client in ("codex", "opencode"):
        report = load(client + "-proof.json")
        check(report["kind"] == "synthetic-loopback-direct-kairos" and report["realModel"] is False)
        check([pair["version"] for pair in report["pairs"]] == ["m4", "current"])
        for pair in report["pairs"]:
            check(pair["client"] == client and pair["persistentPairVerified"])
            check(pair["cliRestartObserved"] and pair["serverRestartObserved"])
            check([r["phase"] for r in pair["sessions"]] == ["old", "changed"])
            setup = pair["independentSetup"]
            check([len(i["sdk"]) for i in setup] == [2, 1])
            check(all(r["autoSync"] and r["wrote"] and r["hits"] == 1 for r in setup[0]["sdk"]))
            check(setup[1]["sdk"] == [{"label": "primary", "wrote": False, "autoSync": True,
                                      "hits": 0, "staleHints": 1}])
            for s in pair["sessions"]:
                old = s["phase"] == "old"
                check(s["storage"] == "persistent" and s["verified"] and s["failure"] is None)
                check(s["nativeResultsMatchClientRequests"] and len(s["requests"]) == 4)
                check(s["client"]["exit"] == 0 and s["client"]["completed"] and not s["client"]["errors"])
                check(s["client"]["calls"] == ["memory_status", "memory_explain", "memory_explain"])
                check(s["processes"] == {"observedCli": True, "cliExited": True,
                                          "observedNodeChildren": 1, "nodeChildrenExited": True})
                prefix = "kairos_" if client == "opencode" else ""
                check(s["discovered"] == [prefix + "memory_explain", prefix + "memory_status"])
                status, target, other = s["returns"]
                check(status["scopeMatch"] and status["repoPathPresent"] and status["dbLocationPresent"])
                check(status["total"] == status["confirmed"] == 1 and status["drifted"] == int(not old))
                check(status["hasLastSync"] and target["subject"] == "primary")
                check(target["eligible"] is old and target["status"] == "confirmed")
                check(target["blockers"] == ([] if old else ["source-digest-mismatch", "source-version-mismatch"]))
                check(target["sourceIdMetadata"] is (not old))
                check(other["subject"] == "other-scope" and not other["eligible"] and other["status"] is None)
                check(other["blockers"] == ["claim-unavailable"])
                for item in s["returns"]:
                    check(item["observationIsStored"] is (pair["version"] == "current"))
                    check(not item["statementPresent"] and not item["sourceBodyPresent"] and not item["digestPresent"])
                    check(re.fullmatch("[a-f0-9]{64}", item["payloadSha256"]))
                count.update(s["client"]["calls"])
    diagnostics = load("parser-trials.json")
    check(len(diagnostics["trials"]) == 2)
    for attempt in diagnostics["trials"]:
        check(len(attempt["sessions"]) == 4 and all(s["exit"] == 1 and not s["verified"]
              and s["failure"] == "invalid_tool_result" for s in attempt["sessions"]))
    return dict(count)


if __name__ == "__main__":
    print(json.dumps(verify()))
