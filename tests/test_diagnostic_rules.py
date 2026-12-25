import pytest

from src.api.airflow_runs import list_runs
from src.collector.airflow_events import write_run_record
from src.pipeline import validation
from src.rules.amounts import UnreadableAmounts, check_amount_rate
from src.rules.memory import memory_evidence
from src.rules.router import classify_incident
from src.rules.source import SourceUnavailable, check_source


def classify(evidence):
    return classify_incident({"error": {"evidence": evidence}})


@pytest.mark.parametrize(("content", "reason"), [
    (None, "missing"), (b"", "empty"), (b"transaction_id,amount\n\n", "empty"),
])
def test_r3_detects_a_missing_or_empty_source(tmp_path, content, reason):
    path = tmp_path / "transactions.csv"
    if content is not None:
        path.write_bytes(content)
    with pytest.raises(SourceUnavailable) as caught:
        check_source(path)
    result = classify(caught.value.diagnostic_evidence)
    assert (result["rule"], result["diagnosis"]["reason"]) == ("R3", reason)
    assert "transactions.csv" in result["diagnosis"]["probable_cause"]


def test_r3_accepts_a_source_with_transactions(tmp_path):
    path = tmp_path / "transactions.csv"
    path.write_bytes(b"transaction_id,amount\n1,15.00\n")
    check_source(path)


def test_r3_covers_validation_copies(tmp_path, monkeypatch):
    monkeypatch.setattr(validation, "VALIDATION_DIR", tmp_path / "validation")
    monkeypatch.setattr(validation, "data_raw", lambda name: tmp_path / name)
    with pytest.raises(SourceUnavailable):
        validation.prepare_source({"run_id": "absent", "params": {"validation_scenario": "nominal"}})


@pytest.mark.parametrize("error", [
    RuntimeError("Py4JJavaError: java.lang.OutOfMemoryError: Java heap space"),
    RuntimeError("java.lang.OutOfMemoryError: GC overhead limit exceeded"),
    MemoryError(),
])
def test_r4_recognizes_real_memory_errors(error):
    result = classify(memory_evidence(error))
    assert result["rule"] == "R4"
    assert result["diagnosis"]["label"] == "Mémoire"


def test_r4_ignores_other_errors():
    assert memory_evidence(ValueError("memory column missing")) is None
    assert memory_evidence(None) is None


def test_r6_uses_the_threshold():
    check_amount_rate(100, 5)
    check_amount_rate(0, 0)
    with pytest.raises(UnreadableAmounts) as caught:
        check_amount_rate(100, 6)
    result = classify(caught.value.diagnostic_evidence)
    assert result["rule"] == "R6"
    assert "6 montants sur 100 (6,0 %)" in result["diagnosis"]["probable_cause"]


@pytest.mark.parametrize("evidence", [
    None, [], {"error_code": "source_unavailable"},
    {"error_code": "source_unavailable", "reason": "late", "source": "x.csv"},
    {"error_code": "unreadable_amounts", "rows": 2, "unreadable": 3},
    {"error_code": "unreadable_amounts", "rows": 0, "unreadable": 0},
])
def test_invalid_evidence_stays_unknown(evidence):
    assert classify(evidence)["known"] is False


@pytest.mark.parametrize(("task_id", "error", "rule"), [
    ("extract_transactions", SourceUnavailable(validation.data_raw("transactions.csv"), "missing"), "R3"),
    ("silver_clean", UnreadableAmounts(4, 2), "R6"),
])
def test_new_rules_reach_the_execution_list(tmp_path, task_id, error, rule):
    write_run_record({
        "dag_id": "datarescue_daily_close", "run_id": "run", "task_id": task_id, "status": "failed",
        "collected_at": "2026-12-25T10:00:00Z",
        "error": {"message": str(error), "evidence": error.diagnostic_evidence},
    }, tmp_path)
    assert list_runs(tmp_path / "predictions", tmp_path)[0]["diagnosis"]["id"] == rule
