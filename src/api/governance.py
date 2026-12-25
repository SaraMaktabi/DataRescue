"""Lignage (rayon d'impact) et journal d'audit des décisions hors Airflow."""

import json
import sqlite3
from contextlib import closing
from pathlib import Path

from fastapi import APIRouter, Query

from src.api import auth
from src.lineage.graph import build_lineage_graph, get_downstream, get_upstream

ROOT = Path(__file__).resolve().parents[2]
AGENT_ANALYSES_DIR = ROOT / "data" / "incidents" / "agent_analyses"
WORKSPACE_DB = ROOT / "data" / "prevyn_incidents.sqlite"
SIMULATION_DBS = {
    "prevention": ROOT / "data" / "prediction" / "prevention_audit.sqlite",
    "repair": ROOT / "data" / "prediction" / "repair_audit.sqlite",
}
router = APIRouter(prefix="/api")

# Table écrite (ou contrôlée) par chaque tâche Airflow : c'est l'origine de l'impact.
TASK_TABLES: dict[str, list[str]] = {
    "extract_transactions": ["source.transactions_csv"],
    "bronze_ingest": ["bronze.transactions"],
    "predict_silver_failure": ["silver.transactions"],
    "silver_clean": ["silver.transactions"],
    "silver_schema_demo": ["silver.transactions"],
    "quality_check_transactions": ["silver.transactions"],
    "continue_to_gold": ["silver.transactions"],
    "validate_schema_repair": ["silver.transactions"],
    "gold_daily_account_summary": ["gold.daily_account_summary"],
    "gold_daily_merchant_summary": ["gold.daily_merchant_summary"],
    "gold_reconciliation_check": ["gold.reconciliation_check"],
    "check_recovery_allowed": ["gold.reconciliation_check"],
    "prepare_recovery": ["gold.reconciliation_check"],
    "report_export": [
        "reports.daily_account_summary", "reports.daily_merchant_summary", "reports.reconciliation_check",
    ],
}


@router.get("/lineage")
def lineage(
    task_id: str | None = Query(default=None, max_length=120),
    rule: str | None = Query(default=None, max_length=20),
) -> dict:
    """Graphe NetworkX et rayon d'impact d'une tâche en échec."""
    graph = build_lineage_graph()
    origin = [node for node in TASK_TABLES.get(task_id or "", []) if node in graph]
    downstream = sorted({node for table in origin for node in get_downstream(graph, table)} - set(origin))
    upstream = sorted({node for table in origin for node in get_upstream(graph, table)} - set(origin))
    # R7 : un écart de réconciliation gèle la publication de tous les rapports.
    blocked = sorted(
        node for node, data in graph.nodes(data=True)
        if rule == "R7" and data["layer"] == "report" and node not in downstream
    )
    return {
        "nodes": [{"id": node, "layer": data["layer"]} for node, data in graph.nodes(data=True)],
        "edges": [[source, target] for source, target in graph.edges()],
        "task_id": task_id,
        "origin": origin,
        "downstream": downstream,
        "upstream": upstream,
        "blocked": blocked,
    }


def agent_events(directory: Path) -> list[dict]:
    events = []
    for path in sorted(directory.glob("*.json")) if directory.exists() else []:
        try:
            analysis = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if not isinstance(analysis, dict) or not analysis.get("analyzed_at"):
            continue
        supervisor = analysis.get("supervisor") or {}
        diagnosis = analysis.get("diagnosis") or {}
        events.append({
            "id": f"llm:{path.stem}",
            "at": analysis["analyzed_at"],
            "kind": "llm",
            "decision": "proposed" if supervisor.get("decision") == "recovery" else "escalated",
            "title": "Analyse de l’agent LLM",
            "detail": supervisor.get("reason") or diagnosis.get("cause") or "",
            "run": {key: analysis.get(key) for key in ("dag_id", "run_id", "task_id")},
            "trace": {
                "modèle": analysis.get("model"),
                "réponse_diagnostic": diagnosis,
                "décision_superviseur": supervisor,
                "plan_de_reprise": analysis.get("recovery"),
            },
        })
    return events


def note_events(path: Path) -> list[dict]:
    if not path.exists():
        return []
    with closing(sqlite3.connect(path)) as database:
        database.row_factory = sqlite3.Row
        if not database.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'notes'").fetchone():
            return []
        rows = database.execute("SELECT dag_id, run_id, task_id, id, author, body, created_at FROM notes").fetchall()
    return [{
        "id": f"note:{row['id']}",
        "at": row["created_at"],
        "kind": "human",
        "decision": "info",
        "title": f"Note de {row['author']}",
        "detail": row["body"],
        "run": {"dag_id": row["dag_id"], "run_id": row["run_id"], "task_id": row["task_id"]},
        "trace": {"auteur": row["author"], "note": row["body"]},
    } for row in rows]


DECISION_EVENTS = {
    "resolved": ("completed", "Incident résolu"),
    "rejected": ("refused", "Incident rejeté"),
    "reopened": ("info", "Incident rouvert"),
}


def decision_events(path: Path) -> list[dict]:
    if not path.exists():
        return []
    with closing(sqlite3.connect(path)) as database:
        database.row_factory = sqlite3.Row
        if not database.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'decisions'").fetchone():
            return []
        rows = database.execute("SELECT * FROM decisions").fetchall()
    return [{
        "id": f"decision:{row['id']}",
        "at": row["created_at"],
        "kind": "human",
        "decision": DECISION_EVENTS[row["outcome"]][0],
        "title": DECISION_EVENTS[row["outcome"]][1],
        "detail": f"Par {row['author']} · {row['reason']}",
        "run": {"dag_id": row["dag_id"], "run_id": row["run_id"], "task_id": row["task_id"]},
        "trace": {"décision": row["outcome"], "auteur": row["author"], "motif": row["reason"]},
    } for row in rows]


ASSIGNMENT_TITLES = {
    "requested": "Prise en charge demandée à {assignee}",
    "accepted": "Prise en charge acceptée par {assignee}",
    "refused": "Prise en charge refusée par {assignee}",
    "cancelled": "Demande à {assignee} annulée",
    "taken": "Incident pris en charge par {assignee}",
    "released": "{assignee} n’est plus en charge",
}


def assignment_events(path: Path) -> list[dict]:
    if not path.is_file():
        return []
    with closing(sqlite3.connect(path)) as database:
        database.row_factory = sqlite3.Row
        if not database.execute(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'assignment_events'"
        ).fetchone():
            return []
        rows = database.execute("SELECT * FROM assignment_events").fetchall()
    return [{
        "id": f"assignment:{row['id']}",
        "at": row["created_at"],
        "kind": "human",
        "decision": "assigned",
        "title": ASSIGNMENT_TITLES[row["action"]].format(assignee=row["assignee"]),
        "detail": f"Par {row['author']}",
        "run": {"dag_id": row["dag_id"], "run_id": row["run_id"], "task_id": row["task_id"]},
        "trace": {"action": row["action"], "personne": row["assignee"], "auteur": row["author"]},
    } for row in rows]


LAUNCH_TITLES = {"closing": "Clôture lancée", "sandbox": "Test en bac à sable lancé"}


def account_events() -> list[dict]:
    """Lancements et gestion des comptes, avec la personne connectée."""
    if not auth.AUTH_DB.is_file():
        return []
    with closing(auth.open_accounts()) as database:
        changes = database.execute("SELECT * FROM account_events").fetchall()
    return [{
        "id": f"launch:{run_id}", "at": row["created_at"], "kind": "human", "decision": "info",
        "title": LAUNCH_TITLES.get(row["kind"], "Exécution lancée"), "detail": f"Par {row['name']}",
        "run": {"dag_id": None, "run_id": run_id, "task_id": None}, "trace": {"lancé_par": row["name"]},
    } for run_id, row in auth.launches().items()] + [{
        "id": f"account:{row['id']}", "at": row["created_at"], "kind": "human", "decision": "info",
        "title": "Gestion des comptes", "detail": f"{row['action']} · par {row['author']}",
        "run": None, "trace": {"auteur": row["author"], "action": row["action"]},
    } for row in changes]


def simulation_events(paths: dict[str, Path]) -> list[dict]:
    events = []
    for kind, path in paths.items():
        if not path.exists():
            continue
        with closing(sqlite3.connect(path)) as database:
            if not database.execute(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'repair_audit'"
            ).fetchone():
                continue
            rows = database.execute("SELECT run_id, event FROM repair_audit").fetchall()
        for run_id, raw in rows:
            event = json.loads(raw)
            if not event.get("confirmed_at"):
                continue
            events.append({
                "id": f"{kind}:{run_id}",
                "at": event["confirmed_at"],
                "kind": "human",
                "decision": "approved",
                "title": "Mesure préventive confirmée" if kind == "prevention" else "Relance mémoire confirmée",
                "detail": f"Mémoire {event.get('old_limit_mb')} → {event.get('new_limit_mb')} Mo",
                "run": {"dag_id": None, "run_id": run_id, "task_id": None},
                "trace": event,
            })
    return events


@router.get("/audit")
def audit() -> dict:
    """Décisions enregistrées hors des exécutions Airflow : agent LLM, notes, mesures confirmées."""
    events = [
        *agent_events(AGENT_ANALYSES_DIR), *note_events(WORKSPACE_DB), *decision_events(WORKSPACE_DB),
        *assignment_events(WORKSPACE_DB), *simulation_events(SIMULATION_DBS), *account_events(),
    ]
    events.sort(key=lambda event: event["at"], reverse=True)
    return {"events": events}
