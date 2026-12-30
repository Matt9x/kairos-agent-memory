"""Offline consistency check. Reads only the two explicitly named redacted reports."""
from __future__ import annotations

from collections import Counter
from itertools import product
import json
import math
from pathlib import Path
import re
from statistics import mean, median


HERE = Path(__file__).resolve().parent
PIN = {
    "m4": ("d0f44e056bb1820eb2be623e4bd8ef6d55fe1e28",
           "b3b14c9366c66651c28dfdc494a589af08bc6ac3828f85e66ec6b86bbb7e0e97",
           "054d22cb2066c494ce04d2f65ee195da8614e8df7cf2b53515f6893fab0f54a0"),
    "field": ("5b905eb9baba67490e1890f080deed2c50ea70cc",
              "cc7e620eb53b1faa8abd346056162d237bb0b24402b501c1565ef3f9c16d5315",
              "ef48132527802e33f15906ec3bddcc5808634c554e31499f8a8be93bdd37c84a"),
}
CLIENTS = {
    "codex": ("0.177.3", "93964f27dbf1e66e88abb933a8dc31e8e8985228ed3a12d001edff8753d082c2"),
    "opencode": ("1.3.14", "fd254474def7ee35f07416cf4674c361f07e7bcd9c7ffb284af21bb011066ee3"),
}
# expected status, validity of the old assertion, original number of anchors
CASES = {"stable": ("hit", True, 1), "unrelated": ("hit", True, 2),
         "unbound_helper": ("hit", False, 1), "bound_helper": ("blocked", False, 2),
         "caller_edit": ("blocked", False, 1), "other_scope": ("miss", True, 1)}


def check(ok):
    if not ok:
        raise ValueError("Incomplete or inconsistent native MCP evidence")


def fields(row, names):
    check(type(row) is dict and set(row) == set(names.split()))


def number(value):
    return type(value) in (float, int) and math.isfinite(value) and value >= 0


def timing(values):
    ordered = sorted(values)
    check(all(number(v) for v in values))
    return {"n": len(values), "mean": round(mean(values), 3), "median": round(median(values), 3),
            "p95": ordered[(95 * len(values) - 1) // 100]}


def verify_pair(pair, client):
    fields(pair, "version client clientVersion clientSha256 serverSha256 case repeat sessions verified "
                 "seedTruth currentTruth sameHead observedRestart staleAllowed")
    check(pair["client"] == client and (pair["clientVersion"], pair["clientSha256"]) == CLIENTS[client])
    check(pair["serverSha256"] == PIN[pair["version"]][2])
    check(pair["verified"] is True and pair["observedRestart"] is True)
    check(pair["seedTruth"] is True and pair["sameHead"] is (pair["case"] in ("stable", "other_scope")))
    expected, truth, n = CASES[pair["case"]]
    check(pair["currentTruth"] is truth and pair["staleAllowed"] is (pair["case"] == "unbound_helper"))
    check(len(pair["sessions"]) == 2)
    for s, phase, name in zip(pair["sessions"], ("seed", "recall"), ("memory_remember", "memory_recall")):
        fields(s, "phase tool allowed clientMs startupMs verified processes summary http result reason eventMatchesWire")
        check(s["phase"] == phase and s["tool"] == name and s["reason"] is None)
        check(s["allowed"] == [("kairos_" if client == "opencode" else "") + name])
        check(s["verified"] is True and s["eventMatchesWire"] is True and len(s["http"]) == 2)
        check(s["processes"] == {"observedCli": True, "observedNodeChildren": 1,
                                 "cliExited": True, "nodeChildrenExited": True})
        for request in s["http"]:
            fields(request, "inputBytes responseBytes")
            check(all(type(x) is int and x > 0 for x in request.values()))
        summary = s["summary"]
        fields(summary, "exit ms completed calls steps errors timeout stderr_bytes stdout_bytes" +
               (" warnings" if client == "codex" else ""))
        check(summary["completed"] is True and summary["exit"] == 0 and not summary["errors"])
        check(summary["timeout"] is False and summary["calls"] == [name])
        check(all(number(summary[k]) for k in ("ms", "steps", "stderr_bytes", "stdout_bytes")))
        check(number(summary.get("warnings", 0)))
        check(0 <= s["startupMs"] <= s["clientMs"])
        check(re.fullmatch("[0-9a-f]{64}", s["result"]["payloadSha256"]))
        check(type(s["result"]["nativeTimingHeader"]) is bool and s["result"]["matchingCopies"] in (1, 2))
    seed, recall = (s["result"] for s in pair["sessions"])
    fields(seed, "stored boundSources statementEcho payloadSha256 nativeTimingHeader matchingCopies")
    fields(recall, "status hits hints oldExamplePresent blockers headMatches syncMs scannedFiles updatedSources "
                   "removedSources drifted payloadSha256 nativeTimingHeader matchingCopies")
    check(all(number(recall[k]) for k in ("syncMs", "scannedFiles", "updatedSources", "removedSources")))
    check(seed["stored"] is True and seed["boundSources"] == n and seed["statementEcho"] is True)
    check(recall["status"] == expected and recall["headMatches"] is True)
    check(recall["hits"] == int(expected == "hit") and recall["hints"] == int(expected == "blocked"))
    check(recall["oldExamplePresent"] is (expected == "hit"))
    if expected == "blocked":
        check(set(recall["blockers"]) <= {"source-digest-mismatch", "source-version-mismatch"})
        check("source-digest-mismatch" in recall["blockers"] and recall["drifted"] == 1)
    else:
        check(not recall["blockers"] and recall["drifted"] == 0)


def verify(directory=HERE):
    groups = []
    for client in CLIENTS:
        text = (directory / f"{client}-native.json").read_text(encoding="utf-8")
        check(not re.search(r"(?i)[a-z]:[\\/]|fixture_[a-f0-9]{12}|\bapi\(|authorization|cookie|userprofile", text))
        data = json.loads(text)
        fields(data, "kind realModel sdk commits treeSha256 promptTemplate pairs")
        check(data["promptTemplate"] == "Use the only available Kairos tool once with exactly the JSON arguments below. "
              "Do not call other tools. Finish when it returns.")
        check(data["kind"] == "native-mcp-deterministic" and data["realModel"] is False and data["sdk"] is False)
        check(data["commits"] == {k: v[0] for k, v in PIN.items()})
        check(data["treeSha256"] == {k: v[1] for k, v in PIN.items()})
        pairs = data["pairs"]
        check(len(pairs) == 24 and {(p["version"], p["case"], p["repeat"]) for p in pairs}
              == set(product(PIN, CASES, (1, 2))))
        check(len({s["result"]["payloadSha256"] for p in pairs for s in p["sessions"]}) == 48)
        for p in pairs:
            verify_pair(p, client)
        for version in PIN:
            subset = [p for p in pairs if p["version"] == version]
            rows = [p["sessions"][1]["result"] for p in subset]
            timings = {phase: {key: timing([p["sessions"][i][key] for p in subset])
                                for key in ("startupMs", "clientMs")} for i, phase in enumerate(("seed", "recall"))}
            groups.append({"client": client, "version": version, "pairs": len(subset),
                           "status": dict(Counter(r["status"] for r in rows)),
                           "staleAllowed": sum(p["staleAllowed"] for p in subset),
                           "syncMs": timing([r["syncMs"] for r in rows]), **timings})
    return {"kind": "native-mcp-deterministic", "pairs": 48, "coldSessions": 96, "groups": groups}


if __name__ == "__main__":
    print(json.dumps(verify(), indent=2, allow_nan=False))
