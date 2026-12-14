from pathlib import Path
from uuid import UUID

import pytest
from fastapi import HTTPException

from src.api import airflow_operations as operations


def test_launches_only_the_selected_closing_scenario(monkeypatch):
    calls = []
    monkeypatch.setattr(operations, "submit_run", lambda *args: calls.append(args))
    request = operations.ClosingLaunch(request_id=UUID(int=1), scenario="gold_balanced")
    result = operations.launch_closing(request)
    assert operations.launch_closing(request) == result
    assert calls == [(operations.ROOT, operations.CLOSING_DAG_ID, result["run_id"],
                      {"validation_scenario": "gold_balanced"})] * 2


def test_sandbox_requires_verified_incident_before_submitting(monkeypatch):
    def invalid_incident(*args):
        raise ValueError("Incident introuvable.")

    monkeypatch.setattr(operations, "repair_evidence", invalid_incident)
    request = operations.SandboxLaunch(request_id=UUID(int=1), source_run_id="unknown", confirm_mapping=True)
    with pytest.raises(HTTPException, match="Incident introuvable") as error:
        operations.launch_sandbox(request)
    assert error.value.status_code == 409


def test_gold_report_available_after_export_even_when_r7_refuses(monkeypatch, tmp_path: Path):
    run = {"dag_run_id": "gold-run", "state": "failed", "conf": {"validation_scenario": "gold_mismatch"}}
    tasks = [
        {"task_id": "report_export", "state": "success"},
        {"task_id": "check_recovery_allowed", "state": "failed"},
    ]
    monkeypatch.setattr(operations, "run_details", lambda *_: (run, tasks))
    monkeypatch.setattr(operations, "report_directory", lambda _: tmp_path)
    report = tmp_path / "reconciliation_check.csv"
    report.write_text("is_reconciled\ntrue\nfalse\n", encoding="utf-8")

    result = operations.operation("closing", "gold-run")
    assert result["state"] == "failed"
    assert result["reconciliation"] == {"days": 2, "non_reconciled": 1}
    assert operations.download_report("closing", "gold-run", "reconciliation_check").path == report

    tasks[0]["state"] = "running"
    assert operations.operation("closing", "gold-run")["reports"] == []
    with pytest.raises(HTTPException) as error:
        operations.download_report("closing", "gold-run", "reconciliation_check")
    assert error.value.status_code == 404


def test_multi_agent_endpoint_returns_workflow_without_launching_recovery(monkeypatch):
    record = {
        "dag_id": "datarescue_daily_close", "run_id": "failed-run", "task_id": "silver_clean",
        "status": "failed", "error": {"message": "Missing column amount", "evidence": {"columns": ["transaction_amount"]}},
    }
    result = {
        "model": "qwen3:14b-q4_K_M",
        "diagnosis": {"cause": "schema", "confidence": 0.95, "evidence": ["amount absente"],
                      "recommended_action": "rename_column", "requires_human_review": False},
        "supervisor": {"decision": "recovery", "reason": "preuves suffisantes"},
        "recovery": {"action": "rename_column", "parameters": {"source": "transaction_amount", "target": "amount"},
                     "reason": "mapping proposé", "requires_sandbox": True, "requires_human_approval": True},
    }
    monkeypatch.setattr(operations, "incident_record", lambda *_: record)
    monkeypatch.setattr(operations, "run_agents", lambda incident: result)
    monkeypatch.setattr(operations, "submit_run", lambda *_: pytest.fail("Une reprise ne doit pas être lancée."))
    response = operations.analyze_incident_with_agents(operations.AgentsAnalysis(source_run_id="failed-run"))
    assert response == result


def test_multi_agent_endpoint_returns_null_recovery_for_human_review(monkeypatch):
    monkeypatch.setattr(operations, "incident_record", lambda *_: {"run_id": "review-run", "error": "unknown"})
    monkeypatch.setattr(operations, "run_agents", lambda incident: {
        "model": "qwen3:14b-q4_K_M", "diagnosis": {},
        "supervisor": {"decision": "human_review", "reason": "preuves insuffisantes"}, "recovery": None,
    })
    response = operations.analyze_incident_with_agents(operations.AgentsAnalysis(source_run_id="review-run"))
    assert response["recovery"] is None


def test_multi_agent_endpoint_maps_ollama_unavailable_to_503(monkeypatch):
    from src.llm_agent.diagnosis import DiagnosisUnavailable

    monkeypatch.setattr(operations, "incident_record", lambda *_: {"run_id": "failed-run", "error": "failure"})
    monkeypatch.setattr(operations, "run_agents", lambda incident: (_ for _ in ()).throw(DiagnosisUnavailable("offline")))
    with pytest.raises(HTTPException) as error:
        operations.analyze_incident_with_agents(operations.AgentsAnalysis(source_run_id="failed-run"))
    assert error.value.status_code == 503


def test_multi_agent_endpoint_returns_404_for_unknown_incident(monkeypatch):
    monkeypatch.setattr(operations, "incident_record", lambda *_: (_ for _ in ()).throw(ValueError("missing")))
    with pytest.raises(HTTPException) as error:
        operations.analyze_incident_with_agents(operations.AgentsAnalysis(source_run_id="missing"))
    assert error.value.status_code == 404
