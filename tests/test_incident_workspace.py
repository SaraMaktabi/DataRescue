from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from src.api import airflow_operations, incident_workspace
from src.llm_agent import handoff


def test_workspace_is_scoped_to_an_incident_and_notes_are_idempotent(monkeypatch, tmp_path):
    reference = {"dag_id": "closing", "run_id": "one", "task_id": "silver"}
    incident = {**reference, "diagnosis": {"id": "R1"}}
    monkeypatch.setattr(incident_workspace, "WORKSPACE_DB", tmp_path / "workspace.sqlite")
    monkeypatch.setattr(incident_workspace, "collected_runs", lambda _: [incident])
    app = FastAPI()
    app.include_router(incident_workspace.router)
    client = TestClient(app)
    base = "/api/airflow/incidents"

    assert client.post(f"{base}/assignment", json={**reference, "run_id": "absent", "assignee": "Samira"}).status_code == 404
    assert client.post(f"{base}/assignment", json={**reference, "assignee": " Samira "}).json()["assignee"] == "Samira"
    note = {**reference, "note_id": "10000000-0000-0000-0000-000000000001", "author": "Samira", "body": "Fichier vérifié."}
    for _ in range(2):
        assert client.post(f"{base}/notes", json=note).status_code == 200

    workspace = client.post(f"{base}/workspace", json=reference).json()
    assert workspace["assignee"] == "Samira"
    assert [note["body"] for note in workspace["notes"]] == ["Fichier vérifié."]
    assert incident_workspace.assigned_incidents() == {("closing", "one", "silver"): "Samira"}


def test_handoff_keeps_the_blocking_check_even_if_the_agent_omits_it(monkeypatch):
    origin = {"source": "pipeline", "run_id": "one", "diagnosis": {
        "id": "R7", "days": 2, "non_reconciled": 1, "proposed_action": "Examiner les écarts.",
    }}
    monkeypatch.setattr(incident_workspace, "incident_record", lambda _: (origin, []))
    monkeypatch.setattr(incident_workspace, "select_facts", lambda *_: ([], "test-model"))
    result = incident_workspace.create_handoff(None)
    assert result["status"] == "Revue humaine requise"
    assert "1 sur 2" in result["facts"][0]
    assert "avant toute reprise" in result["next_step"]


def test_agent_uses_recorded_values_and_handles_unavailable_model(monkeypatch):
    facts = {"observation": "1 colonne requise absente.", "validation": "4 transactions contrôlées."}
    selection = handoff.HandoffSelection(facts=["recovery", "validation", "validation"])
    monkeypatch.setattr(handoff, "ask_ollama", lambda *args, **kwargs: (selection, "test-model"))
    assert handoff.select_facts(facts, "Correctif testé") == ([facts["validation"]], "test-model")

    def unavailable(*args, **kwargs):
        raise handoff.DiagnosisUnavailable

    monkeypatch.setattr(handoff, "ask_ollama", unavailable)
    assert handoff.select_facts(facts, "Correctif testé") == (list(facts.values()), None)


def test_csv_preview_returns_metadata_without_storing_or_launching(monkeypatch, tmp_path):
    example = Path(__file__).resolve().parents[1] / "docs" / "examples" / "transactions-r1-equilibrees.csv"
    monkeypatch.setattr(airflow_operations, "ROOT", tmp_path)
    app = FastAPI()
    app.include_router(airflow_operations.router)
    client = TestClient(app)
    url = "/api/airflow/closings/import/preview"
    response = client.post(url, headers={"Content-Type": "text/csv"}, content=example.read_bytes())
    assert response.status_code == 200
    preview = response.json()
    assert preview["rows"] == 4
    assert not preview["amount_ready"]
    assert preview["amount_columns"] == ["transaction_amount"]
    assert list(tmp_path.iterdir()) == []
    assert client.post(url, headers={"Content-Type": "text/csv"}, content=b"unknown_col\n7").status_code == 422
