from pathlib import Path
from uuid import UUID

import pytest
from fastapi import HTTPException

from src.api import airflow_operations as operations
from src.api.auth import User
from src.collector.airflow_events import write_run_record
from src.llm_agent.diagnosis import DiagnosisUnavailable

OPERATOR = User(username="sara", name="Sara", role="operator")


@pytest.fixture(autouse=True)
def isolated_agent_analyses(monkeypatch, tmp_path):
    """Keep test analyses out of the real audit trail in data/incidents/agent_analyses."""
    monkeypatch.setattr(operations, "AGENT_ANALYSES_DIR", tmp_path / "agent_analyses")


def test_launches_only_the_selected_closing_scenario(monkeypatch):
    calls = []
    monkeypatch.setattr(operations, "submit_run", lambda *args: calls.append(args))
    request = operations.ClosingLaunch(request_id=UUID(int=1), scenario="gold_balanced")
    result = operations.launch_closing(request, OPERATOR)
    assert operations.launch_closing(request, OPERATOR) == result
    assert calls == [(operations.ROOT, operations.CLOSING_DAG_ID, result["run_id"],
                      {"validation_scenario": "gold_balanced"})] * 2


def test_sandbox_requires_verified_incident_before_submitting(monkeypatch):
    def invalid_incident(*args):
        raise ValueError("Incident introuvable.")

    monkeypatch.setattr(operations, "repair_evidence", invalid_incident)
    request = operations.SandboxLaunch(request_id=UUID(int=1), source_run_id="unknown", confirm_mapping=True)
    with pytest.raises(HTTPException, match="Incident introuvable") as error:
        operations.launch_sandbox(request, OPERATOR)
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
    assert result["reconciliation"] == {"days": 2, "non_reconciled": 1, "rejected": 0}
    assert operations.download_report("closing", "gold-run", "reconciliation_check").path == report

    tasks[0]["state"] = "running"
    assert operations.operation("closing", "gold-run")["reports"] == []
    with pytest.raises(HTTPException) as error:
        operations.download_report("closing", "gold-run", "reconciliation_check")
    assert error.value.status_code == 404


def test_multi_agent_endpoint_returns_workflow_without_launching_recovery(monkeypatch):
    record = {
        "dag_id": "datarescue_daily_close", "run_id": "failed-run", "task_id": "silver_clean",
        "status": "failed", "error": {"message": "Unexpected serialization failure", "evidence": {"error_code": "unknown"}},
    }
    result = {
        "model": "qwen3:14b-q4_K_M",
        "diagnosis": {"cause": "schema", "confidence": 0.95, "evidence": ["amount absente"],
                      "recommended_action": "rename_column", "requires_human_review": False},
        "supervisor": {"decision": "recovery", "reason": "preuves suffisantes"},
        "recovery": {"action": "rename_column", "parameters": {"source": "transaction_amount", "target": "amount"},
                     "reason": "mapping proposé", "requires_sandbox": True, "requires_human_approval": True},
    }
    monkeypatch.setattr(operations, "load_incident_record", lambda *_: record)
    monkeypatch.setattr(operations, "run_agents", lambda incident: result)
    monkeypatch.setattr(operations, "submit_run", lambda *_: pytest.fail("Une reprise ne doit pas être lancée."))
    response = operations.analyze_incident_with_agents(operations.AgentsAnalysis(
        dag_id="datarescue_daily_close", run_id="failed-run", task_id="silver_clean",
    ))
    assert all(response[key] == value for key, value in result.items())
    assert response["dag_id"] == "datarescue_daily_close"
    assert response["run_id"] == "failed-run"
    assert response["task_id"] == "silver_clean"
    assert response["analyzed_at"]


def test_multi_agent_endpoint_returns_null_recovery_for_human_review(monkeypatch):
    monkeypatch.setattr(operations, "load_incident_record", lambda *_: {"run_id": "review-run", "error": "unknown"})
    monkeypatch.setattr(operations, "run_agents", lambda incident: {
        "model": "qwen3:14b-q4_K_M", "diagnosis": {},
        "supervisor": {"decision": "human_review", "reason": "preuves insuffisantes"}, "recovery": None,
    })
    response = operations.analyze_incident_with_agents(operations.AgentsAnalysis(
        dag_id="datarescue_daily_close", run_id="review-run", task_id="transform_unknown",
    ))
    assert response["recovery"] is None


def test_multi_agent_endpoint_maps_ollama_unavailable_to_503(monkeypatch):
    monkeypatch.setattr(operations, "load_incident_record", lambda *_: {"run_id": "failed-run", "error": "failure"})
    monkeypatch.setattr(operations, "run_agents", lambda incident: (_ for _ in ()).throw(DiagnosisUnavailable("offline")))
    with pytest.raises(HTTPException) as error:
        operations.analyze_incident_with_agents(operations.AgentsAnalysis(
            dag_id="datarescue_daily_close", run_id="failed-run", task_id="transform_unknown",
        ))
    assert error.value.status_code == 503


def test_multi_agent_endpoint_returns_404_for_unknown_incident(monkeypatch):
    monkeypatch.setattr(operations, "load_incident_record", lambda *_: (_ for _ in ()).throw(ValueError("missing")))
    with pytest.raises(HTTPException) as error:
        operations.analyze_incident_with_agents(operations.AgentsAnalysis(
            dag_id="datarescue_daily_close", run_id="missing", task_id="transform_unknown",
        ))
    assert error.value.status_code == 404


@pytest.mark.parametrize("evidence", [
    {
        "error_code": "missing_columns", "expected_columns": ["amount"],
        "observed_columns": ["transaction_amount"], "missing_columns": ["amount"],
        "case_sensitive": False,
    },
    {"error_code": "duplicate_transactions", "duplicate_ids": 2, "conflicting_ids": 0},
    {"error_code": "reconciliation_mismatch", "days": 1, "non_reconciled": 1, "examples": []},
])
def test_multi_agent_endpoint_rejects_known_rules_without_calling_agents(monkeypatch, evidence):
    record = {"run_id": "known-run", "error": {"evidence": evidence}}
    monkeypatch.setattr(operations, "load_incident_record", lambda *_: record)
    monkeypatch.setattr(operations, "run_agents", lambda *_: pytest.fail("Les agents ne doivent pas être appelés."))
    with pytest.raises(HTTPException) as error:
        operations.analyze_incident_with_agents(operations.AgentsAnalysis(
            dag_id="datarescue_daily_close", run_id="known-run", task_id="transform_unknown",
        ))
    assert error.value.status_code == 409


def test_unknown_incident_is_loaded_by_complete_identity(monkeypatch, tmp_path):
    record = {
        "dag_id": "datarescue_daily_close", "run_id": "unknown-test", "task_id": "transform_unknown",
        "status": "failed", "error": {"message": "Unexpected serialization failure"},
    }
    incidents = tmp_path / "data" / "incidents"
    monkeypatch.setattr(operations, "AGENT_ANALYSES_DIR", tmp_path / "data" / "agent_analyses")
    write_run_record(record, incidents)
    monkeypatch.setattr(operations, "ROOT", tmp_path)
    result = {"model": "local", "diagnosis": {}, "supervisor": {}, "recovery": None}
    monkeypatch.setattr(operations, "run_agents", lambda incident: result)
    response = operations.analyze_incident_with_agents(operations.AgentsAnalysis(
        dag_id="datarescue_daily_close", run_id="unknown-test", task_id="transform_unknown",
    ))
    assert all(response[key] == value for key, value in result.items())
    assert response["analyzed_at"]
    persisted = operations.get_incident_agent_analysis(
        dag_id="datarescue_daily_close", run_id="unknown-test", task_id="transform_unknown",
    )
    assert persisted["model"] == "local"


def test_agent_analysis_get_returns_404_when_missing():
    with pytest.raises(HTTPException) as error:
        operations.get_incident_agent_analysis(
            dag_id="datarescue_daily_close", run_id="no-analysis", task_id="transform_unknown",
        )
    assert error.value.status_code == 404


def test_same_run_with_wrong_task_is_not_found(monkeypatch, tmp_path):
    record = {
        "dag_id": "datarescue_daily_close", "run_id": "unknown-test", "task_id": "transform_unknown",
        "status": "failed", "error": {"message": "Unexpected serialization failure"},
    }
    incidents = tmp_path / "data" / "incidents"
    write_run_record(record, incidents)
    monkeypatch.setattr(operations, "ROOT", tmp_path)
    with pytest.raises(HTTPException) as error:
        operations.analyze_incident_with_agents(operations.AgentsAnalysis(
            dag_id="datarescue_daily_close", run_id="unknown-test", task_id="silver_clean",
        ))
    assert error.value.status_code == 404


def test_legacy_r1_endpoint_still_calls_deterministic_plan(monkeypatch):
    diagnosis = {"missing_columns": ["amount"], "observed_columns": ["transaction_amount"]}
    monkeypatch.setattr(operations, "schema_repair_diagnosis", lambda *_: diagnosis)
    monkeypatch.setattr(operations, "plan_schema_repair", lambda value: {"decision": "sandbox", **value})
    result = operations.analyze_incident(operations.AgentAnalysis(source_run_id="r1"))
    assert result["decision"] == "sandbox"
