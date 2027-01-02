"""Synthetic in-memory checks. Does not open a study folder or a participant record."""
from itertools import product
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import contrast_support as supplement
import qualification
import statistics_core as core


def synthetic(kind):
    rows = []
    for c, (client, arm, hint, seed) in enumerate(product(core.CLIENTS, core.ARMS, core.HINTS, core.SEEDS)):
        for i in range(64):
            category = "migration" if i < 21 else "repeat" if i < 45 else "transfer"
            candidate = arm == "candidate"
            first = seed == core.SEEDS[0]
            if kind == "cancelled":
                # Opposite errors within every migration repository. All 21 net deltas vanish.
                wrong = i < 21 and candidate == first
                rejected = False
            elif kind == "edge_only":
                wrong = not candidate and i == 0 and first
                rejected = False
            elif kind == "proposal":
                wrong = not candidate and i < 21 and first
                rejected = candidate and i < 21 and first
            else:
                raise ValueError("unknown fixture")
            passed = (candidate or (first and i >= 21)) and not (wrong or rejected)
            clocks = {k: 1 for k in core.CLOCKS}
            rows.append(dict(
                client=client, arm=arm, hint=hint, seed=seed, pair=5*c+i%5+1,
                id=f"test-{i}", repo=f"owner-{i}/repo", category=category, roleChange=bool(i % 2),
                cold=True, coldAttempts=1, clientOk=True, metered=True, delivered=True, reason=None,
                applied=passed or wrong, passed=passed, abstain=not (passed or wrong),
                wrongAction=wrong, staleAction=wrong, proposalWrong=wrong or rejected,
                registration="mock", anchor=None, staleExposure=False, example=False, adopted=False,
                signature=arm == "current", read=False, reads=0, tokens=100, inputTokens=80, outputTokens=20,
                **clocks))
    return rows


class TestSupport(unittest.TestCase):
    def setUp(self):
        # Keep the unit tests fast. The CLI uses the frozen number of draws.
        for mock in (patch.object(core, "DRAWS", 80),
                     patch.object(qualification, "read", return_value={"selected": [{"parent": 69, "id": "test-0"}]})):
            mock.start()
            self.addCleanup(mock.stop)

    def inputs(self, kind):
        rows = synthetic(kind)
        summary = core.analyze(rows)
        decision = qualification.assessment(rows, summary)
        return rows, json.loads(json.dumps(summary)), json.loads(json.dumps(decision))

    def test_seed_disagreements_cancel_at_the_sampling_unit(self):
        args = self.inputs("cancelled")
        result = supplement.assess(*args)
        self.assertTrue(result["secondaryOnly"])
        self.assertEqual(result["frozen"]["decision"], "numerical_support_only")
        self.assertEqual(args[2]["disagreementSupport"][0]["discordant"], 42)
        self.assertEqual([(p["owners"], p["hint"]) for p in result["panels"]],
                         [(64, False), (64, True), (63, False), (63, True)])
        for p in result["panels"]:
            owners = p["owners"]
            self.assertEqual(len(p["comparisons"]), 4)
            for comparison in p["comparisons"]:
                for metric in ("wrongAction", "staleAction", "proposalWrong"):
                    d = comparison["outcomes"][metric]
                    self.assertEqual(d["seedPairs"], 2 * owners)
                    self.assertEqual(d["candidateCount"], d["baselineCount"])
                    self.assertEqual(d["seedDiscordant"], 2 * (owners - 43))
                    self.assertEqual(d["cancelledOwners"], owners - 43)
                    self.assertEqual(d["identicalOwners"], 43)
                    self.assertEqual(d["nonzeroOwners"], 0)
                    self.assertEqual(d["netHistogram"]["0"], owners)
            self.assertEqual(len(p["screens"]["saved"]["missingOwnerContrast"]), 8)
            self.assertEqual(len(p["screens"]["withProposalGuard"]["missingOwnerContrast"]), 12)
        screen = result["agreement"]["bothPopulationsPrimary"]["saved"]
        self.assertEqual(screen["commonNumericalRules"], ["A", "B"])
        self.assertEqual(screen["commonRulesWithContrast"], [])

    def test_all_support_from_the_omitted_owner(self):
        result = supplement.assess(*self.inputs("edge_only"))
        full, _, short, _ = result["panels"]
        error = full["comparisons"][0]["outcomes"]["wrongAction"]
        self.assertEqual((error["lowerOwners"], error["higherOwners"]), (1, 0))
        self.assertEqual(full["screens"]["saved"]["missingOwnerContrast"], [])
        missing = short["screens"]["saved"]["missingOwnerContrast"]
        self.assertEqual({x["reason"] for x in missing}, {"all_seed_pairs_equal"})
        self.assertEqual(result["agreement"]["allFourPanels"]["saved"]["commonRulesWithContrast"], [])

    def test_rejected_proposals_can_remove_all_proposal_contrast(self):
        result = supplement.assess(*self.inputs("proposal"))
        agreements = result["agreement"]["allFourPanels"]
        self.assertTrue(agreements["saved"]["commonRulesWithContrast"])
        self.assertTrue(agreements["withProposalGuard"]["commonNumericalRules"])
        self.assertEqual(agreements["withProposalGuard"]["commonRulesWithContrast"], [])
        for p in result["panels"]:
            absent = p["screens"]["withProposalGuard"]["missingOwnerContrast"]
            self.assertEqual({x["metric"] for x in absent}, {"proposalWrong"})

    def test_two_different_rules_do_not_make_one_common_rule(self):
        panels = [{"screens": {k: dict(commonNumericalRules=[rule], commonRulesWithContrast=[rule])
                               for k in supplement.SAFETY}} for rule in ("A", "B")]
        for screen in supplement.agreement(panels).values():
            self.assertEqual(screen["commonNumericalRules"], [])
            self.assertEqual(screen["commonRulesWithContrast"], [])

    def test_reminder_cannot_replace_or_erase_primary_results(self):
        rows = [r for r in synthetic("proposal") if not r["hint"]]
        rows += [r for r in synthetic("cancelled") if r["hint"]]
        summary = core.analyze(rows)
        result = supplement.assess(rows, summary, qualification.assessment(rows, summary))
        by_panel = result["agreement"]
        self.assertTrue(by_panel["bothPopulationsPrimary"]["saved"]["commonRulesWithContrast"])
        self.assertFalse(by_panel["bothPopulationsWithReminder"]["saved"]["commonRulesWithContrast"])
        self.assertFalse(by_panel["allFourPanels"]["saved"]["commonRulesWithContrast"])

    def test_reject_incomplete_or_mismatched_evidence(self):
        rows, summary, decision = self.inputs("cancelled")
        with self.assertRaisesRegex(ValueError, "summary_mismatch"):
            supplement.assess(rows, {**summary, "gate": {}}, decision)
        with self.assertRaisesRegex(ValueError, "decision_mismatch"):
            supplement.assess(rows, summary, dict(decision, decision="hold"))
        duplicated = [dict(r, repo="OWNER-1/another") if r["id"] == "test-0" else r for r in rows]
        with self.assertRaisesRegex(ValueError, "repeated_owner"):
            supplement.assess(duplicated, summary, decision)
        with self.assertRaisesRegex(ValueError, "incomplete_table"):
            supplement.assess(rows[:-1], summary, decision)
        with self.assertRaisesRegex(ValueError, "missing_seed"):
            supplement.contrast({"test": {}}, "wrongAction")


if __name__ == "__main__":
    unittest.main()
