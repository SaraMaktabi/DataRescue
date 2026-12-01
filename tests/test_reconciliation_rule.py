import unittest

from src.rules.reconciliation import diagnose_reconciliation


class ReconciliationRuleTests(unittest.TestCase):
    def test_mismatch_refuses_recovery_and_requires_human_review(self):
        case = {
            "error_code": "reconciliation_mismatch",
            "days": 3,
            "non_reconciled": 1,
            "examples": [{"date": "2026-11-30", "total_debits": 100, "total_credits": 75,
                          "difference": -25}],
        }
        decision = diagnose_reconciliation(case)
        self.assertIsNotNone(decision)
        self.assertEqual(decision["id"], "R7")
        self.assertFalse(decision["recovery_allowed"])
        self.assertEqual(decision["escalation"], "human_review_required")
        self.assertEqual(decision["examples"][0]["difference"], -25)

    def test_balanced_or_incoherent_summary_is_not_an_r7_diagnosis(self):
        valid = {"error_code": "reconciliation_mismatch", "days": 2}
        for invalid in (valid | {"non_reconciled": 0}, valid | {"non_reconciled": 3},
                        valid | {"non_reconciled": True}, None):
            with self.subTest(invalid=invalid):
                self.assertIsNone(diagnose_reconciliation(invalid))
