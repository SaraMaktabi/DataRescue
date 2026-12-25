from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from src.api import airflow_operations, dashboard, governance, incident_workspace
from src.api.auth import User, create_user, current_user
from src.llm_agent import handoff

MANAGER = User(username="malak", name="Malak", role="manager")


def test_workspace_is_scoped_to_an_incident_and_notes_are_idempotent(monkeypatch, tmp_path):
    reference = {"dag_id": "closing", "run_id": "one", "task_id": "silver"}
    incident = {**reference, "diagnosis": {"id": "R1"}}
    monkeypatch.setattr(incident_workspace, "WORKSPACE_DB", tmp_path / "workspace.sqlite")
    monkeypatch.setattr(incident_workspace, "collected_runs", lambda _: [incident])
    app = FastAPI()
    app.include_router(incident_workspace.router)
    app.dependency_overrides[current_user] = lambda: MANAGER
    client = TestClient(app)
    base = "/api/airflow/incidents"
    create_user("samira", "Samira", "operator", "mot-de-passe-test", "Test")

    assert client.post(f"{base}/assignment", json={**reference, "run_id": "absent", "assignee": "Samira"}).status_code == 404
    assert client.post(f"{base}/assignment", json={**reference, "assignee": " Samira "}).json()["request"]["assignee"] == "Samira"
    assert client.post(f"{base}/assignment", json={**reference, "assignee": "Inconnue"}).status_code == 422
    note = {**reference, "note_id": "10000000-0000-0000-0000-000000000001", "body": "Fichier vérifié."}
    for _ in range(2):
        assert client.post(f"{base}/notes", json=note).status_code == 200

    workspace = client.post(f"{base}/workspace", json=reference).json()
    assert workspace["assignee"] is None
    assert [(note["author"], note["body"]) for note in workspace["notes"]] == [("Malak", "Fichier vérifié.")]
    state = incident_workspace.assigned_incidents()["closing", "one", "silver"]
    assert (state["assignee"], state["request"]["author"]) == (None, "Malak")


def assignment_client(monkeypatch, tmp_path):
    reference = {"dag_id": "closing", "run_id": "one", "task_id": "silver"}
    monkeypatch.setattr(incident_workspace, "WORKSPACE_DB", tmp_path / "workspace.sqlite")
    monkeypatch.setattr(incident_workspace, "collected_runs", lambda _: [{**reference, "diagnosis": {"id": "R1"}}])
    app = FastAPI()
    app.include_router(incident_workspace.router)
    users = {
        "Malak": MANAGER,
        "Samira": User(username="samira", name="Samira", role="operator"),
        "Karim": User(username="karim", name="Karim", role="operator"),
    }
    for user in users.values():
        create_user(user.username, user.name, user.role, "mot-de-passe-test", "Test")
    client = TestClient(app)

    def send(author, path="", **fields):
        app.dependency_overrides[current_user] = lambda: users[author]
        return client.post(f"/api/airflow/incidents/assignment{path}", json={**reference, **fields})

    return send


def test_nobody_is_in_charge_without_their_own_agreement(monkeypatch, tmp_path):
    send = assignment_client(monkeypatch, tmp_path)
    assert send("Karim", assignee="Samira").json()["assignee"] is None
    assert send("Karim", assignee="Samira").status_code == 409
    for someone_else in ("Karim", "Malak"):  # Ni le demandeur, ni un responsable.
        assert send(someone_else, "/reply", action="accepted").status_code == 403
        assert send(someone_else, "/reply", action="refused").status_code == 403
    accepted = send("Samira", "/reply", action="accepted").json()
    assert (accepted["assignee"], accepted["request"]) == ("Samira", None)
    assert send("Samira", "/reply", action="accepted").status_code == 409
    assert [(event["action"], event["author"]) for event in accepted["history"]] == [
        ("accepted", "Samira"), ("requested", "Karim"),
    ]
    titles = [event["title"] for event in governance.assignment_events(incident_workspace.WORKSPACE_DB)]
    assert titles == ["Prise en charge demandée à Samira", "Prise en charge acceptée par Samira"]


def test_current_owner_stays_until_the_next_person_accepts(monkeypatch, tmp_path):
    send = assignment_client(monkeypatch, tmp_path)
    assert send("Karim", assignee="Karim").json()["assignee"] == "Karim"
    pending = send("Karim", assignee="Samira").json()
    assert (pending["assignee"], pending["request"]["assignee"]) == ("Karim", "Samira")
    refused = send("Samira", "/reply", action="refused").json()
    assert (refused["assignee"], refused["request"]) == ("Karim", None)
    assert send("Samira", "/reply", action="released").status_code == 403
    assert send("Karim", "/reply", action="released").json()["assignee"] is None


def test_only_the_requester_or_a_manager_cancels_a_request(monkeypatch, tmp_path):
    send = assignment_client(monkeypatch, tmp_path)
    send("Karim", assignee="Malak")
    assert send("Samira", "/reply", action="cancelled").status_code == 403
    assert send("Karim", "/reply", action="cancelled").json()["request"] is None
    assert send("Malak", "/reply", action="accepted").status_code == 409


def decision_client(monkeypatch, tmp_path, rows):
    monkeypatch.setattr(incident_workspace, "WORKSPACE_DB", tmp_path / "workspace.sqlite")
    monkeypatch.setattr(incident_workspace, "collected_runs", lambda _: rows)
    app = FastAPI()
    app.include_router(incident_workspace.router)
    app.dependency_overrides[current_user] = lambda: MANAGER
    client = TestClient(app)

    def decide(number, outcome, **changes):
        return client.post("/api/airflow/incidents/decision", json={
            "dag_id": "closing", "run_id": "one", "task_id": "silver", "outcome": outcome,
            "decision_id": f"10000000-0000-0000-0000-{number:012}", "reason": "Fichier remplacé.",
            **changes,
        })

    return decide


def failed_incident(collected_at="2026-12-01T10:00:00Z"):
    return {"dag_id": "closing", "run_id": "one", "task_id": "silver", "source": "pipeline",
            "diagnosis": {"id": "R3"}, "result": {"collected_at": collected_at}}


def test_incident_is_closed_then_reopened_with_a_full_audit_trail(monkeypatch, tmp_path):
    incident = failed_incident()
    decide = decision_client(monkeypatch, tmp_path, [incident])
    assert decide(1, "reopened").status_code == 409
    assert decide(2, "resolved", reason="  ").status_code == 422
    for _ in range(2):  # Un nouvel envoi de la même décision ne crée pas de doublon.
        assert decide(3, "resolved").json()["decision"]["author"] == "Malak"
    assert decide(4, "rejected").status_code == 409
    assert decide(5, "reopened").json()["decision"] is None
    assert decide(6, "rejected").json()["decision"]["outcome"] == "rejected"

    events = governance.decision_events(incident_workspace.WORKSPACE_DB)
    assert [event["title"] for event in events] == ["Incident résolu", "Incident rouvert", "Incident rejeté"]
    assert events[0]["detail"] == "Par Malak · Fichier remplacé."


def test_new_failure_makes_the_previous_decision_obsolete(monkeypatch, tmp_path):
    incident = failed_incident()
    decide = decision_client(monkeypatch, tmp_path, [incident])
    decide(1, "resolved")
    incident["result"]["collected_at"] = "2099-01-01T10:00:00Z"
    incident_workspace.attach_decisions([incident])
    assert incident["decision"] is None

def test_incident_cannot_be_closed_during_a_recovery(monkeypatch, tmp_path):
    sandbox = {"dag_id": "sandbox", "run_id": "test", "task_id": "validate", "source": "sandbox", "diagnosis": None,
               "result": {"sandbox_validation": {"source_run_id": "one"}}, "recovery": {"status": "submitted"}}
    decide = decision_client(monkeypatch, tmp_path, [failed_incident(), sandbox])
    assert decide(1, "resolved").status_code == 409
    sandbox["recovery"]["status"] = "failed"
    assert decide(1, "resolved").status_code == 200


def test_closed_incident_refuses_a_recovery(monkeypatch, tmp_path):
    incident = failed_incident()
    decide = decision_client(monkeypatch, tmp_path, [incident])
    monkeypatch.setattr(dashboard, "collected_runs", lambda *_: [incident])
    dashboard.require_open_incident("one")
    decide(1, "rejected")
    with pytest.raises(ValueError, match="Rouvre-le"):
        dashboard.require_open_incident("one")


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
    app.dependency_overrides[current_user] = lambda: MANAGER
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
