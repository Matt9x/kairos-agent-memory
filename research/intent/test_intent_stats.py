"""In-memory, constructed data only. No access to project or participant records."""
from itertools import product
import json
from pathlib import Path
from random import Random
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import intent_stats as s


def fixture(n=6):
    slots = [dict(id=f"mock-{i}", repo=f"team-{i:02}/project") for i in range(n)]
    rows = []
    for pair, (client, hint, seed, arm, goal) in enumerate(
            product(s.CLIENTS, s.HINTS, s.SEEDS, s.ARMS, s.GOALS), 1):
        for i, item in enumerate(slots):
            keep = goal == "keep"
            ok = (arm == "choice" or (arm == "guarded" and keep) or
                  (arm == "current" and i % 2 == 0) or (arm == "date" and i == 0))
            old = keep == ok
            offered = arm == "guarded" or (arm == "choice" and keep)
            sig = arm == "current" or (arm == "choice" and not keep)
            reuse = arm == "choice" and keep
            row = dict.fromkeys(s.rep.FLAGS, False)
            row.update(dict.fromkeys((*s.core.CLOCKS, *s.rep.STAGES), 1.0))
            row.update(**item, pair=pair, category="repeat", client=client, goal=goal, arm=arm, seed=seed,
                       hint=hint, operation="reuse" if reuse else "write", reason="PRIVATE_SENTINEL", stop=None,
                       example=offered, initialExample=offered, signature=sig, initialSignature=sig,
                       clientOk=True, delivered=True, cold=True, metered=True, startupObserved=True,
                       tokens=100, inputTokens=70, outputTokens=30, reads=0, coldAttempts=1,
                       wireBytes=20, rounds=3, modelRequests=3, elapsedMs=2000+i, applied=True, passed=ok,
                       proposalWrong=not ok, wrongAction=not ok, adopted=True if reuse else None if offered else False,
                       reuseSaved=reuse, priorRolesSaved=old, priorRolesProposed=old,
                       matchedPrior=old and (reuse or i != 0))
            rows.append(row)
    return slots, rows


class Stress(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        slots, rows = fixture()
        Random(319).shuffle(rows)
        with patch.object(s, "roster", return_value=slots):
            cls.summary = s.analyze(rows)

    def item(self, section, goal=None, left="guarded", right="current"):
        for x in self.summary[section]:
            if x["client"] != "codex" or x["hint"] or x.get("goal") != goal:
                continue
            arms = ((x["left"]["arm"], x["right"]["arm"]) if section == "comparisons"
                    else (x["left"], x["right"]) if section == "interactions" else (x["arm"], right))
            if arms == (left, right):
                return x
        self.fail("missing result")

    def test_dimensions_cost_and_scope(self):
        self.assertEqual(self.summary["design"]["rows"], 576)
        self.assertEqual(self.summary["decision"], "hold")
        self.assertTrue(self.summary["noPolicyChange"])
        self.assertEqual([len(self.summary[k]) for k in ("descriptions", "comparisons", "interactions")],
                         [72, 72, 12])
        self.assertNotIn("PRIVATE_SENTINEL", json.dumps(self.summary, allow_nan=False))
        self.assertNotIn("staleAction", self.item("descriptions", "swap")["rates"])
        self.assertTrue(self.item("descriptions", "swap", "choice")["scriptedIntent"])
        self.assertFalse(self.item("descriptions", "keep")["scriptedIntent"])
        self.assertEqual(self.item("descriptions", "swap")["cost"]["tokens"]["perSuccess"],
                         dict(numerator=1200, denominator=0, value=None))

    def test_paired_interaction_not_difference_of_interval_edges(self):
        keep = self.item("comparisons", "keep")
        swap = self.item("comparisons", "swap")
        self.assertEqual(keep["metrics"]["successDiffPp"]["point"], 50)
        self.assertEqual(swap["metrics"]["successDiffPp"]["point"], -50)
        rng = Random(481103)
        draws = sorted(sum(rng.randrange(6) % 2 for _ in range(6))*100/6 for _ in range(10000))
        self.assertEqual(keep["metrics"]["successDiffPp"]["interval95"], [draws[249], draws[9749]])
        interaction = self.item("interactions")["metrics"]
        self.assertEqual(interaction["successDiffPp"]["interval95"], [-100, -100])
        self.assertEqual(interaction["wrongActionDiffPp"]["interval95"], [100, 100])
        self.assertNotIn("perSuccessTokenRatio", interaction)
        upper = self.item("interactions", left="choice", right="guarded")
        self.assertEqual(upper["metrics"]["successDiffPp"]["point"], 100)

    def test_denominator_zero_in_some_draws(self):
        metric = self.item("comparisons", "keep", right="date")["metrics"]["perSuccessTokenRatio"]
        self.assertAlmostEqual(metric["point"], 1/6)
        self.assertGreater(metric["undefinedDraws"], 0)
        self.assertLess(metric["undefinedDraws"], 10000)
        self.assertIsNone(metric["interval95"])

    def test_matching_the_prior_is_neither_reuse_nor_invalidation(self):
        g = self.item("descriptions", "swap")
        self.assertEqual(g["rates"]["priorRolesSaved"]["numerator"], 12)
        self.assertEqual(g["rates"]["wrongAction"]["numerator"], 12)
        self.assertEqual(g["rates"]["matchedPrior"]["numerator"], 10)
        self.assertEqual(g["adoption"]["unknown"], 12)
        self.assertEqual(g["rates"]["explicitReuse"]["numerator"], 0)
        self.assertEqual(self.item("descriptions", "keep", "choice")["rates"]["explicitReuse"]["numerator"], 12)

    def test_rejected_correct_swap_and_rejected_wrong_keep(self):
        slots, rows = fixture()
        for r in rows:
            if r["arm"] == "guarded":
                r.update(guardDeclined=True, conflict=True, applied=False, passed=False, wrongAction=False,
                         abstain=True, priorRolesSaved=False, priorRolesProposed=False, matchedPrior=False,
                         proposalWrong=r["goal"] == "keep")
        with patch.object(s, "roster", return_value=slots), patch.object(s.core, "DRAWS", 80):
            result = s.analyze(rows)
        for d in result["descriptions"]:
            if d["arm"] == "guarded":
                self.assertEqual(d["guard"]["correctAmongDeclined"]["value"], int(d["goal"] == "swap"))
                self.assertEqual(d["rates"]["wrongAction"]["numerator"], 0)
                self.assertEqual(sum(d["exclusive"].values()), d["tasks"])

    def test_incomplete_or_inconsistent_rows_rejected(self):
        slots, rows = fixture()
        with patch.object(s, "roster", return_value=slots):
            for changes in (dict(goal="keep-now"), dict(pair=2), dict(seed=92001), dict(category="migration"),
                            dict(priorRolesSaved=True), dict(priorRolesProposed=True), dict(staleExposure=True),
                            dict(staleAction=True), dict(metered=False), dict(tokens=200), dict(outputTokens=600),
                            dict(conflict=True), dict(guardDeclined=True), dict(reviewMs=float("inf"))):
                with self.subTest(changes=changes), self.assertRaises(ValueError):
                    s.validate([rows[0] | changes, *rows[1:]])
            for invalid in (rows[1:], [rows[1], *rows[1:]]):
                with self.assertRaises(ValueError):
                    s.validate(invalid)
            slots[1]["repo"] = "TEAM-00/other"
            with self.assertRaisesRegex(ValueError, "invalid_roster"):
                s.validate(rows)

    def test_locked_count_is_not_hardcoded(self):
        for n in (1, 7, 16, 17):
            slots, rows = fixture(n)
            with patch.object(s, "roster", return_value=slots):
                if n <= 16:
                    self.assertEqual(len(s.validate(rows)), 96*n)
                else:
                    with self.assertRaises(ValueError):
                        s.validate(rows)


if __name__ == "__main__":
    unittest.main()
