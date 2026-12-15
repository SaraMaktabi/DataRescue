"""Attribution, notes et passation à partir des incidents collectés."""

import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, StringConstraints

from src.api.airflow_runs import RunKey, collected_runs
from src.llm_agent.handoff import Fact, select_facts

ROOT = Path(__file__).resolve().parents[2]
WORKSPACE_DB = ROOT / "data" / "prevyn_incidents.sqlite"
router = APIRouter(prefix="/api/airflow/incidents")
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
NoteText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)]


class Assignment(RunKey):
    assignee: Name | None


class Note(RunKey):
    note_id: UUID
    author: Name
    body: NoteText


def incident_record(ref: RunKey) -> tuple[dict, list[dict]]:
    rows = collected_runs(ROOT)
    origin = next((row for row in rows if row["diagnosis"] and
                   (row["dag_id"], row["run_id"], row["task_id"]) == ref.key()), None)
    if origin is None:
        raise HTTPException(404, "Dossier d’incident introuvable.")
    return origin, rows


def open_workspace() -> sqlite3.Connection:
    database = sqlite3.connect(WORKSPACE_DB)
    database.row_factory = sqlite3.Row
    try:
        database.executescript("""
            CREATE TABLE IF NOT EXISTS assignments (
                dag_id TEXT NOT NULL, run_id TEXT NOT NULL, task_id TEXT NOT NULL,
                assignee TEXT NOT NULL, PRIMARY KEY (dag_id, run_id, task_id)
            );
            CREATE TABLE IF NOT EXISTS notes (
                dag_id TEXT NOT NULL, run_id TEXT NOT NULL, task_id TEXT NOT NULL,
                id TEXT NOT NULL, author TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL,
                PRIMARY KEY (dag_id, run_id, task_id, id)
            );
        """)
    except sqlite3.Error:
        database.close()
        raise
    return database


def assigned_incidents() -> dict:
    if not WORKSPACE_DB.is_file():
        return {}
    with closing(open_workspace()) as database:
        return {
            (row["dag_id"], row["run_id"], row["task_id"]): row["assignee"]
            for row in database.execute("SELECT * FROM assignments")
        }


def read_workspace(ref: RunKey) -> dict:
    if not WORKSPACE_DB.is_file():
        return {"assignee": None, "notes": []}
    with closing(open_workspace()) as database, database:
        assignment = database.execute(
            "SELECT assignee FROM assignments WHERE dag_id = ? AND run_id = ? AND task_id = ?", ref.key(),
        ).fetchone()
        notes = database.execute("""
            SELECT id, author, body, created_at FROM notes WHERE dag_id = ? AND run_id = ? AND task_id = ?
            ORDER BY created_at DESC, id DESC
        """, ref.key())
        return {"assignee": assignment["assignee"] if assignment else None, "notes": [dict(row) for row in notes]}


@router.post("/workspace")
def workspace(ref: RunKey) -> dict:
    incident_record(ref)
    return read_workspace(ref)


@router.post("/assignment")
def assign(ref: Assignment) -> dict:
    incident_record(ref)
    with closing(open_workspace()) as database, database:
        if ref.assignee is None:
            database.execute("DELETE FROM assignments WHERE dag_id = ? AND run_id = ? AND task_id = ?", ref.key())
        else:
            database.execute("""
                INSERT INTO assignments VALUES (?, ?, ?, ?)
                ON CONFLICT (dag_id, run_id, task_id) DO UPDATE SET assignee = excluded.assignee
            """, (*ref.key(), ref.assignee))
    return read_workspace(ref)


@router.post("/notes")
def add_note(ref: Note) -> dict:
    incident_record(ref)
    with closing(open_workspace()) as database, database:
        database.execute("""
            INSERT INTO notes VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (dag_id, run_id, task_id, id) DO NOTHING
        """, (*ref.key(), str(ref.note_id), ref.author, ref.body, datetime.now(timezone.utc).isoformat()))
    return read_workspace(ref)


RECOVERY_HANDOFF = {
    "approved": ("Reprise approuvée", "Vérifier l’envoi vers Airflow et le relancer si nécessaire."),
    "submitted": ("Reprise envoyée à Airflow", "Suivre l’exécution de la reprise."),
    "prepared": ("Reprise en cours", "Suivre les contrôles et le résultat de la reprise."),
    "completed": ("Reprise terminée", "Consulter les rapports Gold et transmettre le résultat."),
    "refused": ("Reprise refusée", "Faire examiner l’écart par l’équipe de clôture."),
    "failed": ("Échec de la reprise", "Examiner la tâche en échec avant toute nouvelle tentative."),
}


def handoff_facts(origin: dict, rows: list[dict]) -> tuple[dict[Fact, str], str, str]:
    diagnosis = origin["diagnosis"]
    kind = diagnosis["id"]
    sandbox = None
    attempts = []
    if kind in ("R1", "DUP") and origin["source"] == "pipeline":
        attempts = [
            row for row in rows if row["source"] == "sandbox" and row["result"]
            and ((row["result"].get("sandbox_validation") or {}).get("source_run_id")
                 or row["result"].get("source_run_id")) == origin["run_id"]
        ]
        sandbox = next((row for row in attempts if row.get("recovery")
                        and row["recovery"]["sandbox_run_id"] == row["run_id"]), None)
        sandbox = sandbox or next((row for row in attempts if row["result"]["sandbox_validation"]), None)
    validation = sandbox["result"]["sandbox_validation"] if sandbox else None
    recovery = sandbox.get("recovery") if sandbox else None
    reconciliation = diagnosis if kind == "R7" else next((
        row["diagnosis"] for row in rows if recovery and row["source"] == "recovery"
        and row["run_id"] == recovery["run_id"] and (row["diagnosis"] or {}).get("id") == "R7"
    ), None)

    facts: dict[Fact, str] = {}
    status = "Incident à examiner"
    next_step = diagnosis["proposed_action"]
    if recovery:
        status, next_step = RECOVERY_HANDOFF[recovery["status"]]
        facts["recovery"] = status
    elif validation:
        status, next_step = "Correctif testé sur une copie", "Examiner les contrôles puis décider si la reprise peut être approuvée."
    elif kind == "DUP" and diagnosis["conflicting_ids"]:
        status = "Revue humaine requise"
    elif attempts:
        status = "Validation du correctif en échec"
        next_step = "Examiner le dernier résultat du test sur une copie avant de choisir un correctif."

    if reconciliation:
        facts = {"reconciliation": f"Contrôle des totaux en échec ({reconciliation['non_reconciled']}"
                 f" sur {reconciliation['days']} journées en écart).", **facts}
        status = "Revue humaine requise"
        next_step = "Faire examiner les écarts entre débits et crédits avant toute reprise."
    if validation:
        facts["validation"] = (
            f"Nombre de transactions contrôlées après correction sur une copie : {validation['validated_rows']} sur {validation['input_rows']}."
        )
    elif attempts:
        facts["validation"] = "Aucun test du correctif n’a été validé."
    if kind == "R1":
        facts["observation"] = f"{len(diagnosis['missing_columns'])} colonne(s) requise(s) absente(s)."
    elif kind == "DUP":
        facts["observation"] = diagnosis["probable_cause"]
    elif kind == "MEM":
        facts["observation"] = "L’écart de budget mémoire a été observé dans un scénario simulé."
    if "observation" not in facts and "reconciliation" not in facts:
        facts["cause"] = diagnosis["probable_cause"]
    return facts, status, next_step


@router.post("/handoff")
def create_handoff(ref: RunKey) -> dict:
    origin, rows = incident_record(ref)
    facts, status, next_step = handoff_facts(origin, rows)
    selected, model = select_facts(facts, status)
    if "reconciliation" in facts and facts["reconciliation"] not in selected:
        selected = [facts["reconciliation"], *selected[:2]]
    return {"status": status, "facts": selected, "next_step": next_step, "model": model}
