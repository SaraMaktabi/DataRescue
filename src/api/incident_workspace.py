"""Prise en charge, notes et passation à partir des incidents collectés."""

import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException
from pydantic import StringConstraints

from src.api.airflow_runs import RunKey, collected_runs
from src.api.auth import Manager, Operator, team_members
from src.llm_agent.handoff import Fact, select_facts

ROOT = Path(__file__).resolve().parents[2]
WORKSPACE_DB = ROOT / "data" / "prevyn_incidents.sqlite"
router = APIRouter(prefix="/api/airflow/incidents")
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
NoteText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)]


class Assignment(RunKey):
    assignee: Name


class AssignmentReply(RunKey):
    action: Literal["accepted", "refused", "cancelled", "released"]


class Note(RunKey):
    note_id: UUID
    body: NoteText


class Decision(RunKey):
    decision_id: UUID
    outcome: Literal["resolved", "rejected", "reopened"]
    reason: NoteText


def incident_record(ref: RunKey) -> tuple[dict, list[dict]]:
    rows = collected_runs(ROOT)
    origin = next((row for row in rows if row["diagnosis"] and
                   (row["dag_id"], row["run_id"], row["task_id"]) == ref.key()), None)
    if origin is None:
        raise HTTPException(404, "Dossier d’incident introuvable.")
    attach_decisions([origin])
    return origin, rows


def open_workspace() -> sqlite3.Connection:
    database = sqlite3.connect(WORKSPACE_DB)
    database.row_factory = sqlite3.Row
    try:
        database.executescript("""
            CREATE TABLE IF NOT EXISTS assignment_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                dag_id TEXT NOT NULL, run_id TEXT NOT NULL, task_id TEXT NOT NULL,
                action TEXT NOT NULL, assignee TEXT NOT NULL, author TEXT NOT NULL, created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS notes (
                dag_id TEXT NOT NULL, run_id TEXT NOT NULL, task_id TEXT NOT NULL,
                id TEXT NOT NULL, author TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL,
                PRIMARY KEY (dag_id, run_id, task_id, id)
            );
            CREATE TABLE IF NOT EXISTS decisions (
                dag_id TEXT NOT NULL, run_id TEXT NOT NULL, task_id TEXT NOT NULL,
                id TEXT NOT NULL, outcome TEXT NOT NULL, author TEXT NOT NULL, reason TEXT NOT NULL,
                created_at TEXT NOT NULL, PRIMARY KEY (dag_id, run_id, task_id, id)
            );
        """)
    except sqlite3.Error:
        database.close()
        raise
    return database


def apply_assignment(state: dict, event: sqlite3.Row) -> dict:
    """Une demande ne change pas la personne en charge : seul son accord le fait."""
    action = event["action"]
    if action == "requested":
        return {**state, "request": {key: event[key] for key in ("assignee", "author", "created_at")}}
    if action in ("accepted", "taken"):
        return {"assignee": event["assignee"], "request": None}
    if action == "released":
        return {**state, "assignee": None}
    return {**state, "request": None}  # refused, cancelled


def assignment_state(database: sqlite3.Connection, ref: RunKey) -> tuple[dict, list[dict]]:
    history = database.execute("""
        SELECT action, assignee, author, created_at FROM assignment_events
        WHERE dag_id = ? AND run_id = ? AND task_id = ? ORDER BY id
    """, ref.key()).fetchall()
    state = {"assignee": None, "request": None}
    for event in history:
        state = apply_assignment(state, event)
    return state, [dict(event) for event in reversed(history)]


def assigned_incidents() -> dict:
    if not WORKSPACE_DB.is_file():
        return {}
    states: dict = {}
    with closing(open_workspace()) as database:
        for event in database.execute("SELECT * FROM assignment_events ORDER BY id"):
            key = event["dag_id"], event["run_id"], event["task_id"]
            states[key] = apply_assignment(states.get(key, {"assignee": None, "request": None}), event)
    return states


def attach_decisions(rows: list[dict]) -> None:
    """Ajoute à chaque incident clos sa décision finale, ou None s'il est ouvert."""
    latest = {}
    if WORKSPACE_DB.is_file():
        with closing(open_workspace()) as database:
            for row in database.execute("SELECT * FROM decisions ORDER BY rowid"):
                latest[row["dag_id"], row["run_id"], row["task_id"]] = {
                    key: row[key] for key in ("outcome", "author", "reason", "created_at")
                }
    for row in rows:
        if not row["diagnosis"]:
            continue
        decision = latest.get((row["dag_id"], row["run_id"], row["task_id"]))
        failed_at = (row.get("result") or {}).get("collected_at")
        if decision and (decision["outcome"] == "reopened" or (
            # La tâche a échoué de nouveau depuis : la décision ne porte plus sur cet échec.
            failed_at and datetime.fromisoformat(failed_at) > datetime.fromisoformat(decision["created_at"])
        )):
            decision = None
        row["decision"] = decision


def recovery_in_progress(origin: dict, rows: list[dict]) -> bool:
    return any(
        (row.get("recovery") or {}).get("status") in ("approved", "submitted", "prepared")
        and ((row["result"] or {}).get("sandbox_validation") or {}).get("source_run_id") == origin["run_id"]
        for row in rows
    )


def read_workspace(ref: RunKey) -> dict:
    if not WORKSPACE_DB.is_file():
        return {"assignee": None, "request": None, "history": [], "notes": [], "team": team_members()}
    with closing(open_workspace()) as database, database:
        state, history = assignment_state(database, ref)
        notes = database.execute("""
            SELECT id, author, body, created_at FROM notes WHERE dag_id = ? AND run_id = ? AND task_id = ?
            ORDER BY created_at DESC, id DESC
        """, ref.key())
        return {**state, "history": history, "notes": [dict(row) for row in notes], "team": team_members()}


@router.post("/workspace")
def workspace(ref: RunKey) -> dict:
    incident_record(ref)
    return read_workspace(ref)


def record_assignment(database: sqlite3.Connection, ref: RunKey, action: str, assignee: str, author: str) -> None:
    database.execute("""
        INSERT INTO assignment_events (dag_id, run_id, task_id, action, assignee, author, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
    """, (*ref.key(), action, assignee, author, datetime.now(timezone.utc).isoformat()))


@router.post("/assignment")
def assign(ref: Assignment, user: Operator) -> dict:
    """Prend l'incident pour soi, ou demande son accord à une autre personne."""
    incident_record(ref)
    if ref.assignee not in team_members():
        raise HTTPException(422, "Choisis une personne qui a un compte actif.")
    with closing(open_workspace()) as database, database:
        database.execute("BEGIN IMMEDIATE")
        state, _ = assignment_state(database, ref)
        if state["assignee"] == ref.assignee:
            raise HTTPException(409, f"{ref.assignee} est déjà en charge de cet incident.")
        if ref.assignee == user.name:
            record_assignment(database, ref, "taken", user.name, user.name)
        elif state["request"] and state["request"]["assignee"] == ref.assignee:
            raise HTTPException(409, f"Une demande attend déjà la réponse de {ref.assignee}.")
        else:
            record_assignment(database, ref, "requested", ref.assignee, user.name)
    return read_workspace(ref)


@router.post("/assignment/reply")
def reply_assignment(ref: AssignmentReply, user: Operator) -> dict:
    incident_record(ref)
    with closing(open_workspace()) as database, database:
        database.execute("BEGIN IMMEDIATE")
        state, _ = assignment_state(database, ref)
        request = state["request"]
        if ref.action == "released":
            assignee, allowed = state["assignee"], {state["assignee"]}
        else:
            assignee = request["assignee"] if request else None
            allowed = {request["author"] if ref.action == "cancelled" else assignee} if request else set()
        if assignee is None:
            raise HTTPException(409, "Cette demande n’est plus en attente. Actualise le dossier.")
        # Personne ne répond à la place d'un autre. Un responsable peut seulement annuler ou libérer.
        if user.name not in allowed and not (user.role == "manager" and ref.action in ("cancelled", "released")):
            raise HTTPException(403, "Seule la personne concernée peut répondre.")
        record_assignment(database, ref, ref.action, assignee, user.name)
    return read_workspace(ref)


@router.post("/notes")
def add_note(ref: Note, user: Operator) -> dict:
    incident_record(ref)
    with closing(open_workspace()) as database, database:
        database.execute("""
            INSERT INTO notes VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (dag_id, run_id, task_id, id) DO NOTHING
        """, (*ref.key(), str(ref.note_id), user.name, ref.body, datetime.now(timezone.utc).isoformat()))
    return read_workspace(ref)


@router.post("/decision")
def decide(ref: Decision, user: Manager) -> dict:
    """Clôt ou rouvre un incident. Chaque décision est conservée pour l'audit."""
    origin, rows = incident_record(ref)
    with closing(open_workspace()) as database, database:
        known = database.execute(
            "SELECT 1 FROM decisions WHERE dag_id = ? AND run_id = ? AND task_id = ? AND id = ?",
            (*ref.key(), str(ref.decision_id)),
        ).fetchone()
        if not known:
            if ref.outcome == "reopened" and not origin["decision"]:
                raise HTTPException(409, "Cet incident est déjà ouvert.")
            if ref.outcome != "reopened" and origin["decision"]:
                raise HTTPException(409, "Cet incident est déjà clos. Rouvre-le pour changer la décision.")
            if ref.outcome != "reopened" and recovery_in_progress(origin, rows):
                raise HTTPException(409, "Une reprise est en cours. Attends son résultat avant de clore l’incident.")
            database.execute("INSERT INTO decisions VALUES (?, ?, ?, ?, ?, ?, ?, ?)", (
                *ref.key(), str(ref.decision_id), ref.outcome, user.name, ref.reason,
                datetime.now(timezone.utc).isoformat(),
            ))
    attach_decisions([origin])
    return {"decision": origin["decision"]}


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
        next_step = "Faire examiner les écarts de réconciliation avant toute reprise."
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
    elif kind == "R4" and origin["validation_scenario"] == "memory_pressure":
        facts["observation"] = "L’écart de budget mémoire a été observé dans un scénario simulé."
    if "observation" not in facts and "reconciliation" not in facts:
        facts["cause"] = diagnosis["probable_cause"]
    if decision := origin.get("decision"):
        status = "Incident résolu" if decision["outcome"] == "resolved" else "Incident rejeté"
        next_step = f"Aucune action. Décision de {decision['author']} : {decision['reason']}"
    return facts, status, next_step


@router.post("/handoff")
def create_handoff(ref: RunKey) -> dict:
    origin, rows = incident_record(ref)
    facts, status, next_step = handoff_facts(origin, rows)
    selected, model = select_facts(facts, status)
    if "reconciliation" in facts and facts["reconciliation"] not in selected:
        selected = [facts["reconciliation"], *selected[:2]]
    return {"status": status, "facts": selected, "next_step": next_step, "model": model}
