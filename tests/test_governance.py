import json
import sqlite3
from contextlib import closing

from src.api import governance


def test_silver_failure_impacts_gold_and_reports_downstream():
    graph = governance.lineage(task_id="silver_clean", rule="R1")
    assert graph["origin"] == ["silver.transactions"]
    assert graph["upstream"] == ["bronze.transactions", "source.transactions_csv"]
    assert "gold.reconciliation_check" in graph["downstream"]
    assert "reports.daily_account_summary" in graph["downstream"]
    assert len(graph["downstream"]) == 6
    assert graph["blocked"] == []


def test_reconciliation_gap_freezes_every_report():
    graph = governance.lineage(task_id="check_recovery_allowed", rule="R7")
    assert graph["origin"] == ["gold.reconciliation_check"]
    assert graph["downstream"] == ["reports.reconciliation_check"]
    assert graph["blocked"] == ["reports.daily_account_summary", "reports.daily_merchant_summary"]


def test_unknown_task_returns_graph_without_impact():
    graph = governance.lineage(task_id="notify_completion", rule=None)
    assert len(graph["nodes"]) == 11
    assert graph["origin"] == graph["downstream"] == graph["blocked"] == []


def test_audit_merges_agent_notes_and_confirmed_measures(monkeypatch, tmp_path):
    analyses = tmp_path / "agent_analyses"
    analyses.mkdir()
    (analyses / "a.json").write_text(json.dumps({
        "dag_id": "d", "run_id": "r", "task_id": "t", "analyzed_at": "2026-12-01T10:00:00+00:00",
        "model": "qwen", "diagnosis": {"cause": "schema"},
        "supervisor": {"decision": "human_review", "reason": "preuves insuffisantes"}, "recovery": None,
    }), encoding="utf-8")
    (analyses / "broken.json").write_text("{", encoding="utf-8")

    workspace = tmp_path / "workspace.sqlite"
    with closing(sqlite3.connect(workspace)) as database, database:
        database.execute("CREATE TABLE notes (dag_id, run_id, task_id, id, author, body, created_at)")
        database.execute("INSERT INTO notes VALUES ('d', 'r', 't', 'n1', 'Sara', 'vérifié', '2026-12-02T10:00:00+00:00')")

    prevention = tmp_path / "prevention.sqlite"
    with closing(sqlite3.connect(prevention)) as database, database:
        database.execute("CREATE TABLE repair_audit (experiment_id, run_id, event)")
        database.execute("INSERT INTO repair_audit VALUES ('x', 'run', ?)", (json.dumps({
            "old_limit_mb": 1024, "new_limit_mb": 1536, "confirmed_at": "2026-11-30T10:00:00+00:00",
        }),))

    monkeypatch.setattr(governance, "AGENT_ANALYSES_DIR", analyses)
    monkeypatch.setattr(governance, "WORKSPACE_DB", workspace)
    monkeypatch.setattr(governance, "SIMULATION_DBS", {"prevention": prevention, "repair": tmp_path / "missing.sqlite"})

    events = governance.audit()["events"]
    assert [event["kind"] for event in events] == ["human", "llm", "human"]
    assert events[1]["decision"] == "escalated"
    assert events[1]["trace"]["modèle"] == "qwen"
    assert events[2]["title"] == "Mesure préventive confirmée"
