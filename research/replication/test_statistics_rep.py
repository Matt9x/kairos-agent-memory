"""Memory-only synthetic tests. No study folder, source snapshot, user profile or actor."""
from copy import deepcopy
from itertools import product
import json
from pathlib import Path
from random import Random
import sys
from unittest.mock import patch
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import statistics_rep as rep


def fixture(n=6):
    slots = [dict(repo=f"owner{i:02d}/project", id=f"test-{i:02d}",
                  category=("migration", "repeat", "transfer")[i % 3]) for i in range(n)]
    rows = []
    for pair, (client, arm, hint, seed) in enumerate(product(rep.CLIENTS, rep.ARMS, rep.HINTS, rep.SEEDS), 1):
        for i, task in enumerate(slots):
            wrong = (arm in rep.REQUIRED and seed == 92002) or (arm == "date" and i != 0)
            stale = wrong and task["category"] == "migration"
            signature = arm in ("guarded", "candidate", "current")
            row = dict.fromkeys(rep.FLAGS, False)
            row.update(dict.fromkeys((*rep.core.CLOCKS, *rep.STAGES), 1.0))
            row.update(**task, arm=arm, client=client, hint=hint, seed=seed, pair=pair, reason="never_published",
                       applied=True, passed=not wrong, wrongAction=wrong, staleAction=stale, proposalWrong=wrong,
                       matchedPrior=stale, staleProposal=stale, delivered=True, clientOk=True, cold=True,
                       metered=True, startupObserved=True, tokens=100+i, inputTokens=80+i, outputTokens=20,
                       reads=0, modelRequests=3, rounds=3, wireBytes=345, coldAttempts=1, operation="write",
                       stop=None, anchor=None, adopted=False, initialSignature=signature, signature=signature,
                       elapsedMs=2000+i)
            rows.append(row)
    return slots, rows


def held(row, **changes):
    return {**row, "passed": False, "applied": False, "abstain": True, **changes}


class Validation(unittest.TestCase):
    def setUp(self):
        self.slots, self.rows = fixture()
        mock = patch.object(rep, "roster", return_value=self.slots)
        mock.start()
        self.addCleanup(mock.stop)

    def test_follow_locked_roster(self):
        self.assertEqual(len(rep.validate(self.rows)), 6 * 48)
        with self.assertRaisesRegex(ValueError, "incomplete_allocation"):
            rep.validate(self.rows[48:])
        for n in (0, 1, 32, 33):
            slots, rows = fixture(n)
            with patch.object(rep, "roster", return_value=slots):
                if n in (1, 32):
                    self.assertEqual(len(rep.validate(rows)), n*48)
                else:
                    with self.assertRaisesRegex(ValueError, "roster"):
                        rep.validate(rows)
        self.slots[0]["repo"] = "OWNER01/other"
        with self.assertRaisesRegex(ValueError, "duplicate_owner"):
            rep.validate(self.rows)

    def test_no_leakage_or_bad_denominators(self):
        first = self.rows[0]
        for change in ({"hint": 0}, {"seed": 82001}, {"arm": "other"}, {"repo": "other/project"},
                       {"metered": False}, {"tokens": 101}, {"modelRequests": 4}, {"cold": False},
                       {"reviewMs": float("nan")}, {"inputTokens": 80.0}, {"wrongAction": True},
                       {"guardDeclined": True}, {"conflict": True}, {"fallback": True}, {"sourceRead": True},
                       {"staleAction": True}, {"adopted": None}, {"initialSignature": True}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                rep.validate([first | change, *self.rows[1:]])
        with self.assertRaisesRegex(ValueError, "duplicate_cell"):
            rep.validate([self.rows[1], *self.rows[1:]])

    def test_guard_counts_and_missing_proposals_are_disjoint(self):
        subset = [r for r in self.rows if r["arm"] == "guarded"][:6]
        good = held(subset[0], guardDeclined=True)
        bad = held(subset[1], guardDeclined=True, proposalWrong=True, conflict=True,
                   initialExample=True, example=True, adopted=None)
        absent = held(subset[2], operation="absent", stop="parallel_actions")
        declined = held(subset[3], operation="abstain")
        blocked = held(subset[4], proposalWrong=True)
        saved = dict(subset[5], fallback=True)
        changes = [good, bad, absent, declined, blocked, saved]
        for row, update in zip(subset, changes):
            row.update(update)
        rep.validate(self.rows)
        result = rep.describe(subset)
        self.assertEqual(result["exclusive"], dict(guardRejectedWrong=1, guardRejectedCorrect=1,
                         explicitAbstention=1, parallelWithoutProposal=1, otherUnappliedWrong=1, successfulSave=1))
        self.assertEqual(result["rates"]["proposalWrong"]["numerator"], 2)
        self.assertEqual(result["events"]["otherGuardDeclines"], 1)
        self.assertEqual(result["events"]["wrongConflictDeclines"], 1)
        self.assertEqual(result["events"]["fallbackDelivered"], 1)
        self.assertEqual(result["cost"]["tokens"]["perSuccess"]["value"], 615)
        self.assertIsNone(rep.describe(subset[:-1])["cost"]["tokens"]["perSuccess"]["value"])
        for change in ({"conflict": True}, {"guardDeclined": True}, {"anchor": "changed"}):
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, "guard_mismatch"):
                rep.validate([r | change if r is subset[5] else r for r in self.rows])

    def test_owner_contrast_can_vanish(self):
        left = [dict(repo="x", wrongAction=True), dict(repo="x", wrongAction=False)]
        detail = rep.support(left, left[::-1], "wrongAction")
        self.assertEqual((detail["nonzeroOwners"], detail["cancelledOwners"]), (0, 1))
        self.assertFalse(rep.omissions(["one"], [], [], [], [], 2)["available"])


class Analysis(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        slots, rows = fixture()
        Random(391).shuffle(rows)
        with patch.object(rep, "roster", return_value=slots):
            cls.summary = rep.analyze(rows)

    def comparison(self, arm, client="codex"):
        return next(c for c in self.summary["comparisons"] if c["client"] == client and c["kind"] == "arm"
                    and not c["left"]["hint"] and c["right"]["arm"] == arm)

    def test_raw_counts_complete_scope_and_no_study_text(self):
        self.assertEqual(len(self.summary["comparisons"]), 48)
        self.assertEqual(self.summary["design"]["rows"], 288)
        self.assertTrue(self.summary["noPolicyChange"])
        self.assertNotIn("never_published", json.dumps(self.summary))
        self.assertEqual(json.loads(json.dumps(self.summary, allow_nan=False)), self.summary)
        for arm, client in product(rep.BASELINES, (*rep.CLIENTS, "all")):
            c = self.comparison(arm, client)
            self.assertEqual(set(c["metrics"]), set(rep.METRICS))
            self.assertEqual(c["left"]["tasks"], 24 if client == "all" else 12)
            self.assertEqual(sum(v["count"] for v in c["pairedDispositions"]), c["left"]["tasks"])
            self.assertEqual(len(c["leaveOneOwnerOut"]["omissions"]), 6)
        c = self.comparison("m4")
        self.assertEqual(c["paired"]["passed"]["wins"], 6)
        self.assertEqual(c["paired"]["wrongAction"]["losses"], 0)
        self.assertEqual(c["right"]["tokensPerSuccess"]["value"], 205)
        self.assertEqual(c["metrics"]["perSuccessElapsedRatio"]["point"], .5)
        self.assertEqual(c["metrics"]["perSuccessTokenRatio"]["interval95"], [.5, .5])
        self.assertEqual(c["leaveOneOwnerOut"]["allPointRules"], ["A", "B"])
        self.assertEqual(self.summary["gate"]["primary"]["afterEachOmission"], ["A", "B"])

    def test_joint_draws_and_zero_success_rule(self):
        rng = Random(481103)
        counts = [sum(rng.randrange(6) % 3 == 0 for _ in range(6)) for _ in range(10000)]
        points = sorted(-100*n/12 for n in counts)
        for client in (*rep.CLIENTS, "all"):
            metric = self.comparison("none", client)["metrics"]["staleActionDiffPp"]
            self.assertEqual(metric["interval95"], [points[249], points[9749]])
        date = self.comparison("date")
        metric = date["metrics"]["perSuccessTokenRatio"]
        self.assertGreater(metric["undefinedDraws"], 0)
        self.assertIsNone(metric["interval95"])
        self.assertIsNone(date["leaveOneOwnerOut"]["omissions"][0]["points"]["perSuccessTokenRatio"])

    def test_no_mixed_rules_or_missing_safety_support(self):
        data = deepcopy(self.summary["comparisons"])
        first, second = [c for c in data if c["client"] == "codex" and c["kind"] == "arm"
                         and not c["left"]["hint"] and c["right"]["arm"] in rep.REQUIRED]
        first["ownerSupport"]["staleAction"]["nonzeroOwners"] = 0
        gate = rep.gate(data, False)
        self.assertEqual(gate["commonRules"], ["A", "B"])
        self.assertEqual(gate["withOwnerSupport"], [])
        first["metrics"]["perSuccessTokenRatio"].update(point=.86, interval95=[.80, .90])
        second["metrics"]["successDiffPp"].update(point=2, interval95=[-2, 4])
        self.assertEqual(rep.gate(data, False)["commonRules"], [])

    def test_adverse_strong_comparator_is_flagged(self):
        data = deepcopy(self.summary["comparisons"])
        current = next(c for c in data if c["kind"] == "arm" and c["right"]["arm"] == "current")
        current["metrics"]["wrongActionDiffPp"]["point"] = 1
        gate = self.summary["gate"]
        reasons, adverse, _ = rep.restrictions([], data, gate["primary"], gate["hinted"])
        self.assertIn("adverse_point_against_active_control", reasons)
        self.assertEqual(adverse[0]["metrics"], ["wrongActionDiffPp"])

    def test_incomplete_delivery_and_reversed_intervals_prevent_overclaiming(self):
        data = deepcopy(self.summary["comparisons"])
        candidate = next(c for c in data if c["kind"] == "arm" and c["right"]["arm"] == "none"
                         and c["left"]["hint"] and c["client"] == "opencode")
        candidate["metrics"]["successDiffPp"].update(point=-2, interval95=[-3, -1])
        panels = [rep.gate(data, h) for h in rep.HINTS]
        _, rows = fixture()
        rows[0]["delivered"] = False
        reasons, _, _ = rep.restrictions(rows, data, *panels)
        self.assertIn("opposite_intervals_across_prompts", reasons)
        self.assertIn("incomplete_client_or_delivery", reasons)

    def test_omission_can_remove_the_only_informative_owner(self):
        data = deepcopy(self.summary["comparisons"])
        first = next(c for c in data if c["kind"] == "arm" and not c["left"]["hint"]
                     and c["right"]["arm"] == "none" and c["client"] == "codex")
        first["ownerSupport"]["staleAction"]["nonzeroOwners"] = 1
        gate = rep.gate(data, False)
        self.assertTrue(gate["withOwnerSupport"])
        self.assertFalse(gate["afterEachOmission"])


if __name__ == "__main__":
    unittest.main()
