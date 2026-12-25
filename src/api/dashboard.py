"""Interface locale de consultation des expériences de prédiction."""

import csv
import hashlib
import io
import json
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal

from fastapi import Depends, FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from src.api.admin import router as admin_router
from src.api.airflow_operations import router as operations_router
from src.api.airflow_recovery import AirflowUnavailable, submit_recovery
from src.api.airflow_runs import collected_runs
from src.api.auth import Manager, Operator, launches, protect, require_second_person, router as auth_router
from src.api.governance import router as governance_router
from src.api.incident_workspace import assigned_incidents, attach_decisions, router as incident_router
from src.llm_agent.diagnosis import DiagnosisUnavailable, analyze
from src.pipeline.recovery import (
    APPROVALS_DB, approve_recovery, check_repair_evidence, mark_recovery_submitted, read_sandbox_validation,
)

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "data" / "prediction"
EXPERIMENT = DATA / "xgb_detection"
app = FastAPI(title="DataRescue", dependencies=[Depends(protect)])
app.include_router(auth_router)
app.include_router(admin_router)
app.include_router(operations_router)
app.include_router(incident_router)
app.include_router(governance_router)

SIMULATED_DIAGNOSES = {
    "memory_pressure": (
        "Pression mémoire",
        "Vérifier l’utilisation mémoire et le volume de données traité.",
        "Pic mémoire simulé de {observed_peak_memory_mb} Mo pour une limite de {memory_limit_mb} Mo.",
    ),
    "source_quality": (
        "Qualité des données source",
        "Contrôler les valeurs manquantes dans le fichier source.",
        "Taux de valeurs manquantes de {input_null_rate_pct} % dans les données simulées.",
    ),
    "source_delay": (
        "Retard de la source",
        "Vérifier l’heure de livraison du fichier source.",
        "Retard d’arrivée simulé de {arrival_delay_min} min.",
    ),
}


def read_csv(path: Path) -> list[dict]:
    with path.open(encoding="utf-8-sig", newline="") as stream:
        return list(csv.DictReader(stream))


def verified_history(history_path: Path, expected_sha256: str | None) -> list[dict]:
    try:
        contents = history_path.read_bytes()
    except FileNotFoundError:
        return []
    if hashlib.sha256(contents).hexdigest() != expected_sha256:
        return []
    with io.StringIO(contents.decode("utf-8-sig"), newline="") as stream:
        return list(csv.DictReader(stream))


def load_prevention(history_path: Path, expected_sha256: str | None) -> dict:
    plans = {}
    for row in verified_history(history_path, expected_sha256):
        if not row["volume_delta_pct"] or float(row["volume_delta_pct"]) < 50:
            continue
        limit = int(row["memory_limit_mb"])
        plans[row["run_id"]] = {
            "input_rows": int(row["input_rows"]),
            "volume_mean_7d": float(row["volume_mean_7d"]),
            "volume_delta_pct": float(row["volume_delta_pct"]),
            "old_limit_mb": limit,
            "new_limit_mb": (3 * limit + 1) // 2,
        }
    return plans


def load_diagnostics(history_path: Path, expected_sha256: str | None) -> dict:
    diagnostics = {}
    for row in verified_history(history_path, expected_sha256):
        rule = SIMULATED_DIAGNOSES.get(row.get("simulated_cause"))
        if row.get("failed") != "1" or rule is None:
            continue
        cause, check, evidence = rule
        diagnostics[row["run_id"]] = {
            "cause": cause, "evidence": evidence.format_map(row), "check": check,
        }
        if row["simulated_cause"] == "memory_pressure":
            limit = int(row["memory_limit_mb"])
            diagnostics[row["run_id"]]["repair"] = {
                "old_limit_mb": limit,
                "new_limit_mb": (3 * limit + 1) // 2,
                "observed_peak_mb": float(row["observed_peak_memory_mb"]),
            }
    return diagnostics


def read_experiment() -> tuple[dict, list[dict]]:
    try:
        report = json.loads((EXPERIMENT / "report.json").read_text(encoding="utf-8"))
        predictions = read_csv(EXPERIMENT / "test_predictions.csv")
    except FileNotFoundError as exc:
        raise HTTPException(503, "Le rapport XGBoost et les prédictions du test sont requis.") from exc
    return report, predictions


class RepairConfirmation(BaseModel):
    confirmed: Literal[True]


class RecoveryConfirmation(RepairConfirmation):
    sandbox_run_id: str = Field(min_length=1, max_length=250)


@app.post("/api/diagnostics/{run_id}/analysis")
def analyze_failure(run_id: str, user: Operator) -> dict:
    report, predictions = read_experiment()
    row = next((row for row in predictions if row["run_id"] == run_id and row["failed"] == "1"), None)
    if row is None:
        raise HTTPException(404, "Panne introuvable dans le test.")
    diagnosis = load_diagnostics(DATA / "mon_test.csv", report.get("input_sha256")).get(run_id)
    try:
        return analyze(row["task_id"], diagnosis)
    except DiagnosisUnavailable as exc:
        raise HTTPException(503, str(exc)) from exc


def repair_events(path: Path, experiment_id: str) -> dict:
    if not path.exists():
        return {}
    with closing(sqlite3.connect(path)) as database:
        if not database.execute(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'repair_audit'"
        ).fetchone():
            return {}
        return {
            run_id: json.loads(event) for run_id, event in database.execute(
                "SELECT run_id, event FROM repair_audit WHERE experiment_id = ?", (experiment_id,),
            )
        }


@app.post("/api/repairs/{run_id}")
def simulate_repair(run_id: str, confirmation: RepairConfirmation, user: Manager) -> dict:
    report, predictions = read_experiment()
    if not any(row["run_id"] == run_id and row["failed"] == "1" for row in predictions):
        raise HTTPException(404, "Panne introuvable dans le test.")
    experiment_id = report.get("input_sha256")
    diagnostics = load_diagnostics(DATA / "mon_test.csv", experiment_id)
    plan = diagnostics.get(run_id, {}).get("repair")
    if plan is None:
        raise HTTPException(409, "Aucune relance mémoire disponible pour cette panne.")

    headroom = round(plan["new_limit_mb"] - plan["observed_peak_mb"], 2)
    event = {
        **plan,
        "action": "memory_retry_simulation",
        "confirmed_by": user.name,
        "confirmed_at": datetime.now(timezone.utc).isoformat(),
        "headroom_mb": headroom,
    }
    return store_event(DATA / "repair_audit.sqlite", experiment_id, run_id, event)


def store_event(path: Path, experiment_id: str, run_id: str, event: dict) -> dict:
    with closing(sqlite3.connect(path)) as database, database:
        database.execute("""
            CREATE TABLE IF NOT EXISTS repair_audit (
                experiment_id TEXT NOT NULL,
                run_id TEXT NOT NULL,
                event TEXT NOT NULL,
                PRIMARY KEY (experiment_id, run_id)
            )
        """)
        database.execute(
            "INSERT INTO repair_audit VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
            (experiment_id, run_id, json.dumps(event)),
        )
        stored, = database.execute(
            "SELECT event FROM repair_audit WHERE experiment_id = ? AND run_id = ?",
            (experiment_id, run_id),
        ).fetchone()
    return json.loads(stored)


@app.post("/api/prevention/{run_id}")
def confirm_prevention(run_id: str, confirmation: RepairConfirmation, user: Manager) -> dict:
    report, predictions = read_experiment()
    if not any(row["run_id"] == run_id and row["selected_alert"] == "1" for row in predictions):
        raise HTTPException(404, "Alerte introuvable dans le test.")
    experiment_id = report.get("input_sha256")
    plan = load_prevention(DATA / "mon_test.csv", experiment_id).get(run_id)
    if plan is None:
        raise HTTPException(409, "Le volume entrant ne justifie pas cette proposition.")
    return store_event(DATA / "prevention_audit.sqlite", experiment_id, run_id, {
        **plan,
        "action": "preventive_memory_simulation",
        "confirmed_by": user.name,
        "confirmed_at": datetime.now(timezone.utc).isoformat(),
    })


@app.get("/api/dashboard")
def dashboard() -> dict:
    report, predictions = read_experiment()

    try:
        explanations = read_csv(EXPERIMENT / "shap_alerts.csv")
    except FileNotFoundError:
        explanations = []
    try:
        comparison = read_csv(DATA / "model_comparison" / "comparison.csv")
    except FileNotFoundError:
        comparison = []
    diagnostics = load_diagnostics(DATA / "mon_test.csv", report.get("input_sha256"))
    prevention = load_prevention(DATA / "mon_test.csv", report.get("input_sha256"))

    return {
        "period": report["splits"]["test"],
        "metrics": report["test"]["selected_threshold"],
        "threshold": report["operating_point"]["threshold"],
        "predictions": [
            {
                "run_id": row["run_id"], "date": row["date"], "task": row["task_id"],
                "score": float(row["failure_score"]), "alert": row["selected_alert"] == "1",
                "failed": row["failed"] == "1",
                "diagnostic": diagnostics.get(row["run_id"]) if row["failed"] == "1" else None,
                "prevention": prevention.get(row["run_id"]) if row["selected_alert"] == "1" else None,
            }
            for row in predictions
        ],
        "explanations": {
            row["run_id"]: [row[key] for key in ("facteur_1", "facteur_2", "facteur_3") if row[key]]
            for row in explanations
        },
        "comparison": comparison,
        "repair_events": repair_events(DATA / "repair_audit.sqlite", report.get("input_sha256")),
        "prevention_events": repair_events(DATA / "prevention_audit.sqlite", report.get("input_sha256")),
    }


@app.get("/api/airflow/executions")
def airflow_executions() -> dict:
    rows = collected_runs(ROOT, APPROVALS_DB)
    assignments, launched = assigned_incidents(), launches()
    for row in rows:
        if row["source"] == "sandbox":
            row["launched_by"] = launched.get(row["run_id"], {}).get("name")
        if row["diagnosis"]:
            assignment = assignments.get((row["dag_id"], row["run_id"], row["task_id"])) or {}
            row["assignee"] = assignment.get("assignee")
            row["assignment_request"] = assignment.get("request")
    attach_decisions(rows)
    return {"executions": rows}


def require_open_incident(source_run_id: str) -> None:
    rows = [row for row in collected_runs(ROOT, APPROVALS_DB)
            if row["source"] == "pipeline" and row["run_id"] == source_run_id and row["diagnosis"]]
    attach_decisions(rows)
    if any(row["decision"] for row in rows):
        raise ValueError("Cet incident est clos. Rouvre-le avant d’approuver une reprise.")


@app.post("/api/airflow/recoveries", status_code=202)
def create_recovery(confirmation: RecoveryConfirmation, user: Manager) -> dict:
    require_second_person(confirmation.sandbox_run_id, user)
    incidents = ROOT / "data" / "incidents"
    try:
        sandbox = read_sandbox_validation(incidents, confirmation.sandbox_run_id)
        check_repair_evidence(incidents, sandbox)
        require_open_incident(sandbox.source_run_id)
        approval = approve_recovery(APPROVALS_DB, confirmation.sandbox_run_id, sandbox, user.name)
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    if not approval.submitted_at:
        try:
            submit_recovery(ROOT, approval.run_id)
        except AirflowUnavailable as exc:
            raise HTTPException(503, str(exc)) from exc
        mark_recovery_submitted(APPROVALS_DB, approval.run_id)
    return {"run_id": approval.run_id}


app.mount("/", StaticFiles(directory=ROOT / "frontend" / "dist", html=True, check_dir=False))
