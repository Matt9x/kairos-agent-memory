"""Synthetic tests only. No fixtures, source repositories, model or desktop needed."""
from copy import deepcopy
from itertools import product
import json
from pathlib import Path
from random import Random
import sys
from tempfile import TemporaryDirectory
import unittest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import statistics_core as core


def synthetic():
    rows = []
    for pair, (client, arm, hint, seed) in enumerate(product(core.CLIENTS, core.ARMS, core.HINTS, core.SEEDS), 1):
        for i in range(64):
            passed = seed == 82001
            if arm == "candidate":
                passed = not hint or (i < 16 and seed == 82001)
            if arm == "current":
                passed = i < (1 if hint else 32)
            if arm == "date":
                passed = False
            example = arm in ("candidate", "m4") and i % 2 == 0
            adopted = (True if i % 4 == 0 else None) if example else False
            wrong = arm == "candidate" and hint and not passed
            rows.append({
                "id": f"fixture-{i:02d}", "repo": f"synthetic-only-{i:02d}",
                "category": core.CATEGORIES[i % 3], "client": client, "arm": arm,
                "hint": hint, "seed": seed, "pair": pair, "cold": True,
                "passed": passed, "applied": passed or wrong, "abstain": not (passed or wrong),
                "proposalWrong": wrong, "wrongAction": wrong, "staleAction": wrong and i >= 32,
                "delivered": True, "example": example, "signature": arm == "current",
                "adopted": adopted, "read": seed == 82001, "reads": 2 if seed == 82001 else 0,
                "inputTokens": 80, "outputTokens": 20, "tokens": 100,
                "elapsedMs": 100 + i, "clientMs": 90, "startupMs": i, "registrationMs": 1.5,
                "retrievalMs": 2, "reviewMs": 1, "clientOk": True, "reason": "private-fixture-value",
                "unused": "must-not-survive",
            })
    return rows


class StrictInput(unittest.TestCase):
    def setUp(self):
        self.rows = synthetic()

    def test_full_design_only(self):
        self.assertEqual(len(core.validate(self.rows)), 2560)
        for bad in (self.rows[:-1], self.rows + [self.rows[0]], [self.rows[0]] + self.rows[:-1]):
            with self.assertRaises(core.InvalidData):
                core.validate(bad)
        for patch in [{"id": "fixture-01"}, {"repo": "synthetic-only-01"}, {"category": "transfer"},
                      {"client": "custom"}, {"arm": "proposed"}, {"hint": 1}, {"seed": 82003},
                      {"pair": 0}, {"pair": 2}, {"cold": False}]:
            with self.subTest(patch=patch), self.assertRaises(core.InvalidData):
                core.validate([self.rows[0] | patch] + self.rows[1:])

    def test_no_unknown_coercion_or_impossible_accounts(self):
        for patch in [{"tokens": 99}, {"inputTokens": 80.0}, {"reads": 0}, {"startupMs": -1},
                      {"clientMs": float("inf")}, {"reviewMs": float("nan")}, {"delivered": None},
                      {"adopted": 0}, {"adopted": None}, {"adopted": True}, {"passed": None},
                      {"clientOk": False}, {"applied": False}, {"abstain": True},
                      {"proposalWrong": True}, {"staleAction": True}, {"wrongAction": True},
                      {"signature": True}, {"example": True}, {"reason": []}]:
            with self.subTest(patch=patch), self.assertRaises(core.InvalidData):
                core.validate([self.rows[0] | patch] + self.rows[1:])
        row = next(r for r in self.rows if r["example"] and r["applied"])
        for patch in ({"adopted": False}, {"delivered": False}, {"signature": True}):
            with self.subTest(patch=patch), self.assertRaises(core.InvalidData):
                core._validate_row(row | patch)

    def test_invalid_jsonl_fails_closed(self):
        with TemporaryDirectory(dir=HERE, prefix="stats-") as d:
            source = Path(d) / "synthetic.jsonl"
            for invalid in ("", '{"k":1,"k":2}', '{"v":NaN}', "not a json object"):
                source.write_text(invalid + "\n")
                with self.assertRaisesRegex(core.InvalidData, "^invalid_json_line_1$"):
                    core.read_jsonl(source)

    def test_failures_are_costed_and_not_upgraded_by_a_successful_client(self):
        r = self.rows[0]
        failed = r | {"clientOk": False, "abstain": True, "applied": False, "passed": False,
                      "tokens": 600, "inputTokens": 580}
        refused = r | {"abstain": True, "applied": False, "passed": False, "proposalWrong": True}
        for row in (r, failed, refused):
            core._validate_row(row)
        group = core._describe([r, failed, refused])
        self.assertEqual(group["rates"]["passed"], {"numerator": 1, "denominator": 3, "value": 1 / 3})
        self.assertEqual(group["clientFailures"], 1)
        self.assertEqual(group["rates"]["wrongAction"]["numerator"], 0)
        self.assertEqual(group["rates"]["proposalWrong"]["numerator"], 1)
        self.assertEqual(group["cost"]["tokens"]["perSuccess"]["value"], 800)
        self.assertIsNone(group["adoption"]["adoptedAmongKnownOffered"]["value"])
        self.assertIsNone(core._describe([])["cost"]["elapsedMs"]["p95"])


class Analysis(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.report = core.analyze(synthetic())

    def compare(self, arm, hint=False, client="codex"):
        return next(c for c in self.report["comparisons"] if c["kind"] == "arm" and c["client"] == client
                    and c["right"]["arm"] == arm and c["left"]["hint"] is hint)

    def test_raw_pairs_and_exact_joint_seeds(self):
        self.assertEqual(len(self.report["descriptions"]), 180)
        self.assertEqual(len(self.report["comparisons"]), 39)
        comparison = self.compare("none")
        self.assertEqual(comparison["paired"]["passed"], {"wins": 64, "losses": 0, "leftOnly": 64,
                                                        "rightOnly": 0, "both": 64, "neither": 0})
        self.assertEqual(comparison["right"]["tokensPerSuccess"]["value"], 200)
        self.assertEqual(comparison["metrics"]["successDiffPp"]["interval95"], [50.0, 50.0])
        self.assertEqual(comparison["metrics"]["perSuccessTokenRatio"]["interval95"], [0.5, 0.5])
        self.assertTrue(self.report["gate"]["primary"]["passes"])
        self.assertEqual(self.report["gate"]["primary"]["commonRules"], ["A", "B"])
        self.assertFalse(self.report["gate"]["hinted"]["passes"])
        self.assertEqual(self.report["gate"]["commonRulesAcrossHints"], [])
        flips = self.report["gate"]["hintSensitivity"][0]
        self.assertIn("successDiffPp", flips["oppositeIntervals"])
        self.assertEqual(self.compare("none", True)["paired"]["wrongAction"]["losses"], 112)
        self.assertEqual(self.compare("none", True)["paired"]["staleAction"]["losses"], 64)
        self.assertEqual(self.compare("none", True)["paired"]["proposalWrong"]["losses"], 112)

    def test_resampling_repositories_not_independent_tasks(self):
        # In this fixture all tasks on a repo agree in the current arm. Rebuild
        # its distribution directly using the 64 repository labels.
        rng = Random(481103)
        draws = sorted(100 * sum(rng.randrange(64) >= 32 for _ in range(64)) / 64 for _ in range(10_000))
        expected = [draws[249], draws[9749]]
        for client in ("codex", "opencode", "all"):
            metric = self.compare("current", client=client)["metrics"]["successDiffPp"]
            self.assertEqual(metric["interval95"], expected)
            self.assertEqual(metric["definedDraws"], 10_000)

    def test_zero_denominators_and_partial_bootstrap(self):
        no_successes = self.compare("date")
        self.assertIsNone(no_successes["right"]["tokensPerSuccess"]["value"])
        metric = no_successes["metrics"]["perSuccessTokenRatio"]
        self.assertEqual(metric, {"point": None, "interval95": None, "definedDraws": 0, "undefinedDraws": 10_000})
        sparse = self.compare("current", True)["metrics"]["perSuccessTokenRatio"]
        self.assertIsNotNone(sparse["point"])
        self.assertGreater(sparse["undefinedDraws"], 0)
        self.assertGreater(sparse["definedDraws"], 0)
        self.assertIsNone(sparse["interval95"])
        self.assertIsNone(core._delta([0, 0, 0, 0, 50], [2, 0, 0, 0, 50], 2)[-1])
        self.assertIsNone(core._delta([2, 0, 0, 0, 50], [2, 0, 0, 0, 0], 2)[-1])

    def test_adoption_distributions_and_redaction(self):
        row = next(r for r in self.report["descriptions"] if r["client"] == "codex"
                   and r["hint"] is False and r["arm"] == "candidate" and r["category"] == "all")
        self.assertEqual(row["adoption"]["unknown"], 32)
        self.assertEqual(row["adoption"]["yes"], 32)
        self.assertEqual(row["adoption"]["no"], 64)
        self.assertEqual(row["adoption"]["adoptedAmongKnownOffered"]["value"], 1)
        self.assertEqual(row["adoption"]["confirmedAmongOffered"]["value"], 0.5)
        timing = row["cost"]["startupMs"]
        self.assertEqual((timing["mean"], timing["median"], timing["p95"]), (31.5, 31.5, 60))
        encoded = json.dumps(self.report, allow_nan=False)
        for name in ("private-fixture-value", "must-not-survive", "synthetic-only-", "fixture-"):
            self.assertNotIn(name, encoded)

    def test_exact_boundary_and_no_mixed_rule_promotion(self):
        def synthetic_metric(point, minimum, maximum):
            return {"point": point, "interval95": [minimum, maximum], "definedDraws": 10_000, "undefinedDraws": 0}
        comparisons = deepcopy(self.report["comparisons"])
        for c in comparisons:
            if c["kind"] != "arm" or c["left"]["hint"]:
                continue
            metrics = c["metrics"]
            metrics["successDiffPp"] = synthetic_metric(3, 3, 4)
            metrics["perSuccessTokenRatio"] = synthetic_metric(0.86, 0.80, 0.87)
        self.assertEqual(core._gate(comparisons, False)["commonRules"], ["A"])
        one = next(c["metrics"] for c in comparisons if c["kind"] == "arm" and c["client"] == "opencode"
                   and c["right"]["arm"] == "m4" and c["left"]["hint"] is False)
        one["proposalWrongDiffPp"] = synthetic_metric(-1, -3, 1)
        self.assertTrue(core._gate(comparisons, False)["passes"])
        self.assertFalse(core._gate(comparisons, False)["withProposalGuard"]["passes"])
        one["successDiffPp"] = synthetic_metric(-1, -2, 4)
        one["perSuccessTokenRatio"] = synthetic_metric(0.85, 0.80, 0.85)
        self.assertTrue(core._criterion(one)["B"])
        self.assertFalse(core._gate(comparisons, False)["passes"])
        one["perSuccessTokenRatio"]["interval95"][1] = 0.85001
        self.assertFalse(core._criterion(one)["B"])
        one["perSuccessTokenRatio"]["interval95"][1] = 0.85
        for key in ("wrongActionDiffPp", "staleActionDiffPp"):
            unsafe = one | {key: synthetic_metric(0, -2, 0.01)}
            self.assertFalse(core._criterion(unsafe)["B"])
        one["perSuccessTokenRatio"]["undefinedDraws"] = 1
        self.assertFalse(core._criterion(one)["B"])

    def test_results_do_not_depend_on_jsonl_order(self):
        rows = synthetic()
        Random(41).shuffle(rows)
        self.assertEqual(core.analyze(rows), self.report)


if __name__ == "__main__":
    unittest.main()
