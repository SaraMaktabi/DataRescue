import pytest

from src.rules import router
from src.rules.router import classify_incident


@pytest.mark.parametrize(("evidence", "rule"), [
    ({"error_code": "missing_columns", "expected_columns": ["amount"],
      "observed_columns": ["transaction_amount"], "missing_columns": ["amount"], "case_sensitive": False}, "R1"),
    ({"error_code": "duplicate_transactions", "duplicate_ids": 2, "conflicting_ids": 0}, "DUP"),
    ({"error_code": "reconciliation_mismatch", "days": 1, "non_reconciled": 1, "examples": []}, "R7"),
])
def test_classify_incident_reuses_known_rules(evidence, rule):
    result = classify_incident({"error": {"evidence": evidence}})
    assert result["known"] is True
    assert result["rule"] == rule
    assert result["diagnosis"]["id"] == rule


def test_classify_incident_routes_unknown_evidence_to_agents():
    assert classify_incident({"error": {"message": "Unexpected serialization failure"}}) == {
        "known": False, "rule": None, "diagnosis": None,
    }


def test_classify_incident_uses_explicit_registry(monkeypatch):
    def diagnose_test(evidence):
        return {"id": "TEST", "evidence": evidence}

    monkeypatch.setattr(router, "DIAGNOSTIC_RULES", [diagnose_test])
    result = classify_incident({"error": {"evidence": {"error_code": "temporary"}}})
    assert result == {"known": True, "rule": "TEST", "diagnosis": {
        "id": "TEST", "evidence": {"error_code": "temporary"},
    }}
