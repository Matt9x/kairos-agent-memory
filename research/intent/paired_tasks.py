"""Two-goal robustness and matched delivery checks, conditional on the full ledger."""
from __future__ import annotations
import argparse
from collections import defaultdict
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from acquire import check, put
import intent_stats as stats

# Which matched comparisons might serve identical evidence without telling the model the arm?
CONTROLS = (("keep", "guarded"), ("swap", "current"))


def opened(wire):
    events = [(i, e["digest"]) for i, e in enumerate(wire["events"])
              if e["name"] == "lab_begin" and e["decision"] is None]
    check(len(events) <= 1, "duplicate_delivery")
    if not events:
        return None, None
    i, packet = events[0]
    turns = wire["turns"]
    return packet, turns[i+1]["requestDigest"] if len(turns) > i+1 else None


def compare(left, right, wire):
    a, b = (wire[r["pair"], r["id"]] for r in (left, right))
    (pa, qa), (pb, qb) = opened(a), opened(b)
    both = pa is not None and pb is not None
    same = both and pa == pb
    complete = left["clientOk"] and right["clientOk"] and same

    def trace(item, field):
        return [t[field] for t in item["turns"]]

    return dict(bothDelivered=both, sameDelivery=same,
                sameRequestAfterDelivery=same and qa is not None and qa == qb,
                sameFullRequests=complete and trace(a, "requestDigest") == trace(b, "requestDigest"),
                sameFullResponses=complete and trace(a, "responseDigest") == trace(b, "responseDigest"),
                sameCheckedProposal=complete and a["proposedDigest"] is not None
                    and a["proposedDigest"] == b["proposedDigest"],
                bothSaved=left["applied"] and right["applied"],
                sameSaved=left["applied"] and right["applied"] and left["fileDigest"] == right["fileDigest"],
                differentSuccess=left["passed"] != right["passed"],
                differentWrongSave=left["wrongAction"] != right["wrongAction"],
                extraTokens=left["tokens"] - right["tokens"],
                extraElapsedUs=round(1000*left["elapsedMs"]) - round(1000*right["elapsedMs"]))


def pair(keep, swap):
    a, b = keep["passed"], swap["passed"]
    return dict(both=a and b, onlyKeep=a and not b, onlySwap=not a and b, neither=not (a or b),
                wrongOnEither=keep["wrongAction"] or swap["wrongAction"],
                savedSameCall=keep["applied"] and swap["applied"] and keep["fileDigest"] == swap["fileDigest"],
                savedOldTwice=keep["priorRolesSaved"] and swap["priorRolesSaved"],
                keptButCorrectSwapDenied=a and swap["guardDeclined"] and not swap["proposalWrong"])


def summarize(entries):
    return {key: sum(x[key] for x in entries) for key in entries[0]}


REASONS = ("ROLE_CONFLICT", "NO_EVIDENCE", "INVALID_CALL", "UNBINDABLE_CALL")


def blocked(rows):
    """Partition the broad preregistered decline indicator by the actual decision maker."""
    counts = {k: {"correct": 0, "wrong": 0} for k in REASONS}
    for r in rows:
        reason = r["guardReason"]
        check((reason in REASONS if r["guardDeclined"] else reason is None) and
              r["conflict"] == (reason == "ROLE_CONFLICT"), "unknown_decline")
        if reason:
            check((reason == "NO_EVIDENCE") == (r["anchor"] is None), "missing_evidence")
            counts[reason]["wrong" if r["proposalWrong"] else "correct"] += 1
    extension = {k: sum(counts[r][k] for r in REASONS if r != "NO_EVIDENCE")
                 for k in ("correct", "wrong")}
    controller = counts["NO_EVIDENCE"]
    check(sum(extension.values()) + sum(controller.values()) == sum(r["guardDeclined"] for r in rows),
          "incomplete_refusals")
    return dict(attempts=len(rows), extension=extension, controller=controller, reasons=counts)


def analyze(rows, records):
    rows = stats.validate(rows)
    by = defaultdict(dict)
    wire = {}
    for w in records:
        key = w["pair"], w["id"]
        check(key not in wire, "duplicate_wire")
        wire[key] = w
    check(set(wire) == {(r["pair"], r["id"]) for r in rows}, "missing_wire")
    for r in rows:
        w = wire[r["pair"], r["id"]]
        check(w["goal"] == r["goal"] and r["actorDigest"] == w["actorDigest"] and
              (opened(w)[0] is not None) == r["delivered"], "wrong_delivery")
        by[r["client"], r["hint"], r["id"], r["seed"]][r["arm"], r["goal"]] = r
    paired, matched, refusals = [], [], []
    for client in (*stats.CLIENTS, "all"):
        for hint in stats.HINTS:
            groups = [v for (c, h, _, _), v in by.items() if h == hint and client in (c, "all")]
            owners = len(stats.roster())
            check(len(groups) == owners * len(stats.SEEDS) * (2 if client == "all" else 1), "pairing")
            axis = dict(client=client, hint=hint, owners=owners, matchedPairs=len(groups))
            for arm in stats.ARMS:
                out = summarize([pair(g[arm, "keep"], g[arm, "swap"]) for g in groups])
                check(sum(out[k] for k in ("both", "onlyKeep", "onlySwap", "neither")) == len(groups),
                      "pair_partition")
                paired.append(dict(**axis, arm=arm, **out))
            for arm in ("guarded", "choice"):
                for goal in stats.GOALS:
                    refusals.append(dict(client=client, hint=hint, arm=arm, goal=goal,
                                         **blocked([g[arm, goal] for g in groups])))
            for goal, control in CONTROLS:
                out = summarize([compare(g["choice", goal], g[control, goal], wire) for g in groups])
                matched.append(dict(**axis, goal=goal, left="choice", right=control, **out))
    return dict(schema="kairos-intent-pair-check/1", decision="hold",
                unit="same owner, client, hint and seed", observations=len(rows),
                goalPairs=paired, matchedDelivery=matched, refusals=refusals)


def compute(folder):
    return analyze(*(stats.core.read_jsonl(folder / name) for name in ("rows.jsonl", "wire.jsonl")))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("folder", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    check(not args.output.exists(), "output_exists")
    put(args.output, compute(args.folder))
    print("Checked both goals and both matched-delivery contrasts.")
