"""Commandes locales et suivi des exécutions depuis ReFlow."""

import csv
import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from src.agents.context import build_incident
from src.agents.persistence import load_agent_analysis, save_agent_analysis
from src.agents.workflow import run_agents
from src.api.airflow_recovery import AirflowUnavailable, airflow_request, submit_run
from src.api.airflow_runs import Prediction, Result, read_records
from src.api.auth import Operator, User, allow, record_launch
from src.collector.airflow_events import run_record_path
from src.llm_agent.diagnosis import DiagnosisUnavailable
from src.llm_agent.schema_assistant import plan_duplicate_repair, plan_schema_repair
from src.pipeline.imported_transactions import MAX_CSV_BYTES, store_import, validate_csv
from src.pipeline.recovery import RECOVERY_DAG_ID
from src.pipeline.silver.sandbox import (
    SANDBOX_DAG_ID,
    duplicate_repair_diagnosis,
    repair_evidence,
    repair_plan,
    schema_repair_diagnosis,
)
from src.pipeline.validation import (
    IMPORTED_SCENARIO,
    RECOVERY_SCENARIO,
    VALIDATION_CASES,
    report_directory,
)
from src.rules.router import classify_incident

ROOT = Path(__file__).resolve().parents[2]
AGENT_ANALYSES_DIR = ROOT / "data" / "incidents" / "agent_analyses"
CLOSING_DAG_ID = "datarescue_daily_close"
DAGS = {"closing": CLOSING_DAG_ID, "sandbox": SANDBOX_DAG_ID, "recovery": RECOVERY_DAG_ID}
RunKind = Literal["closing", "sandbox", "recovery"]
ReportName = Literal["reconciliation_check", "daily_account_summary", "daily_merchant_summary"]
REPORTS = ("reconciliation_check", "daily_account_summary", "daily_merchant_summary")
router = APIRouter(prefix="/api/airflow")


class ClosingLaunch(BaseModel):
    request_id: UUID
    scenario: Literal["gold_balanced", "gold_mismatch", "missing_amount", "memory_pressure", "memory_safe"]


class SandboxLaunch(BaseModel):
    request_id: UUID
    source_run_id: str = Field(min_length=1, max_length=250)
    confirm_mapping: Literal[True]
    source_column: str | None = Field(default=None, min_length=1, max_length=128)
    repair_kind: Literal["rename", "deduplicate"] = "rename"


class AgentAnalysis(BaseModel):
    source_run_id: str = Field(min_length=1, max_length=250)
    repair_kind: Literal["rename", "deduplicate"] = "rename"


class AgentsAnalysis(BaseModel):
    dag_id: str = Field(min_length=1, max_length=250)
    run_id: str = Field(min_length=1, max_length=250)
    task_id: str = Field(min_length=1, max_length=250)


def load_incident_record(incidents: Path, dag_id: str, run_id: str, task_id: str) -> dict:
    """Load one incident by its complete Airflow identity."""
    path = run_record_path(incidents, dag_id, run_id, task_id)
    try:
        record = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise ValueError("Incident introuvable.") from exc
    expected = {"dag_id": dag_id, "run_id": run_id, "task_id": task_id, "status": "failed"}
    if not isinstance(record, dict) or any(record.get(key) != value for key, value in expected.items()):
        raise ValueError("Incident introuvable.")
    return record


@router.post("/incidents/agent", dependencies=[Depends(allow("operator", "manager"))])
def analyze_incident(request: AgentAnalysis) -> dict:
    try:
        if request.repair_kind == "deduplicate":
            return plan_duplicate_repair(duplicate_repair_diagnosis(ROOT / "data" / "incidents", request.source_run_id))
        diagnosis = schema_repair_diagnosis(ROOT / "data" / "incidents", request.source_run_id)
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    except DiagnosisUnavailable as exc:
        raise HTTPException(503, str(exc)) from exc
    try:
        return plan_schema_repair(diagnosis)
    except DiagnosisUnavailable as exc:
        raise HTTPException(503, str(exc)) from exc


def incident_history(ref: AgentsAnalysis) -> dict:
    """Derniers résultats de la même tâche et score ML de cette exécution."""
    results = sorted(
        (row for row in read_records(ROOT / "data" / "incidents", Result)
         if (row.dag_id, row.task_id) == (ref.dag_id, ref.task_id) and row.run_id != ref.run_id),
        key=lambda row: row.collected_at,
    )
    prediction = next((row for row in read_records(ROOT / "data" / "airflow_predictions", Prediction)
                       if row.key() == (ref.dag_id, ref.run_id, ref.task_id) and row.status == "scored"), None)
    return {
        "recent_results": [row.status for row in results[-5:]],
        "prediction": prediction.model_dump(include={"failure_score", "threshold", "alert"}) if prediction else None,
    }


@router.post("/incidents/agents", dependencies=[Depends(allow("operator", "manager"))])
def analyze_incident_with_agents(request: AgentsAnalysis) -> dict:
    """Run the proposal-only Diagnosis/Supervisor/Recovery workflow."""
    try:
        record = load_incident_record(ROOT / "data" / "incidents", request.dag_id, request.run_id, request.task_id)
    except ValueError as exc:
        raise HTTPException(404, "Incident introuvable.") from exc

    routed = classify_incident(record)
    if routed["known"]:
        raise HTTPException(
            409,
            f"Incident couvert par {routed['rule']}. Utiliser le workflow déterministe.",
        )

    incident = build_incident(record, **incident_history(request))
    try:
        result = run_agents(incident)
    except DiagnosisUnavailable as exc:
        raise HTTPException(503, str(exc)) from exc
    analysis = {
        "dag_id": request.dag_id,
        "run_id": request.run_id,
        "task_id": request.task_id,
        "analyzed_at": datetime.now(UTC).isoformat(),
        "clues": incident,
        **result,
    }
    save_agent_analysis(analysis, AGENT_ANALYSES_DIR)
    return analysis


@router.get("/incidents/agents")
def get_incident_agent_analysis(
    dag_id: str = Query(min_length=1, max_length=250),
    run_id: str = Query(min_length=1, max_length=250),
    task_id: str = Query(min_length=1, max_length=250),
) -> dict:
    try:
        return load_agent_analysis(AGENT_ANALYSES_DIR, dag_id, run_id, task_id)
    except ValueError as exc:
        raise HTTPException(404, "Analyse agents introuvable.") from exc


def launch(kind: RunKind, request_id: UUID, conf: dict, user: User) -> dict:
    run_id = imported_run_id(request_id) if conf.get("validation_scenario") == IMPORTED_SCENARIO else f"prevyn_{kind}_{request_id.hex}"
    record_launch(run_id, kind, user)
    try:
        submit_run(ROOT, DAGS[kind], run_id, conf)
    except AirflowUnavailable as exc:
        raise HTTPException(503, str(exc)) from exc
    return {"run_id": run_id}


def imported_run_id(request_id: UUID) -> str:
    return f"prevyn_import_{request_id.hex}"


@router.post("/closings", status_code=202)
def launch_closing(request: ClosingLaunch, user: Operator) -> dict:
    return launch("closing", request.request_id, {"validation_scenario": request.scenario}, user)


async def read_import(request: Request) -> bytes:
    if request.headers.get("content-type", "").split(";")[0].lower() != "text/csv":
        raise HTTPException(415, "Importe un fichier CSV.")
    contents = bytearray()
    async for chunk in request.stream():
        if len(contents) + len(chunk) > MAX_CSV_BYTES:
            raise HTTPException(413, "Le fichier CSV dépasse la limite de 5 Mio.")
        contents.extend(chunk)
    return bytes(contents)


@router.post("/closings/import/preview")
async def preview_import(request: Request, user: Operator) -> dict:
    contents = await read_import(request)
    try:
        return await run_in_threadpool(validate_csv, contents)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.post("/closings/import/{request_id}", status_code=202)
async def launch_import(request_id: UUID, request: Request, user: Operator) -> dict:
    contents = await read_import(request)
    try:
        await run_in_threadpool(store_import, imported_run_id(request_id), contents)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    return await run_in_threadpool(launch, "closing", request_id, {"validation_scenario": IMPORTED_SCENARIO}, user)


@router.post("/sandboxes", status_code=202)
def launch_sandbox(request: SandboxLaunch, user: Operator) -> dict:
    try:
        args = (ROOT / "data" / "incidents", request.source_run_id, request.confirm_mapping, request.source_column)
        if request.repair_kind == "rename":
            column = repair_evidence(*args)["source_column"]
        else:
            repair_plan(*args, request.repair_kind)
            column = None
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    return launch("sandbox", request.request_id, {
        "source_run_id": request.source_run_id,
        "confirm_mapping": True,
        "source_column": column,
        **({"repair_kind": request.repair_kind} if request.repair_kind == "deduplicate" else {}),
    }, user)


@router.get("/sandboxes/active")
def active_sandboxes() -> dict:
    query = urlencode({"state": ["running", "queued"], "limit": 100}, doseq=True)
    try:
        result = airflow_request(ROOT, f"dags/{SANDBOX_DAG_ID}/dagRuns?{query}")
    except (AirflowUnavailable, URLError, TimeoutError, ValueError) as exc:
        raise HTTPException(503, "Le suivi en direct du bac à sable est indisponible.") from exc
    return {"runs": [
        {"run_id": run["dag_run_id"], "source_run_id": run["conf"]["source_run_id"]}
        for run in result["dag_runs"]
        if run["state"] in ("running", "queued") and (run.get("conf") or {}).get("source_run_id")
    ]}


def run_details(kind: RunKind, run_id: str) -> tuple[dict, list[dict]]:
    # Airflow run identifiers never need path separators.
    if not run_id or len(run_id) > 250 or any(character in run_id for character in "/\\") or run_id in (".", ".."):
        raise HTTPException(404, "Exécution introuvable.")
    path = f"dags/{DAGS[kind]}/dagRuns/{quote(run_id, safe='')}"
    try:
        run = airflow_request(ROOT, path)
        tasks = airflow_request(ROOT, path + "/taskInstances?" + urlencode({"limit": 100}))
    except HTTPError as exc:
        if exc.code == 404:
            raise HTTPException(404, "Exécution introuvable dans Airflow.") from exc
        raise HTTPException(503, f"Le suivi Airflow est indisponible (HTTP {exc.code}).") from exc
    except (AirflowUnavailable, URLError, TimeoutError, ValueError) as exc:
        raise HTTPException(503, str(exc) if isinstance(exc, AirflowUnavailable) else "Airflow est indisponible.") from exc
    return run, tasks["task_instances"]


def available_reports(kind: RunKind, run: dict, tasks: list[dict]) -> dict[str, Path]:
    if not any(task["task_id"] == "report_export" and task["state"] == "success" for task in tasks):
        return {}
    conf = run.get("conf") or {}
    scenario = RECOVERY_SCENARIO if kind == "recovery" else conf.get("validation_scenario")
    if kind == "sandbox" or scenario not in (*VALIDATION_CASES, RECOVERY_SCENARIO):
        return {}
    directory = report_directory({"run_id": run["dag_run_id"], "params": {"validation_scenario": scenario}})
    return {name: path for name in REPORTS if (path := directory / f"{name}.csv").is_file()}


@router.get("/operations/{kind}/{run_id}")
def operation(kind: RunKind, run_id: str) -> dict:
    run, tasks = run_details(kind, run_id)
    reports = available_reports(kind, run, tasks)
    reconciliation = None
    if report := reports.get("reconciliation_check"):
        with report.open(encoding="utf-8-sig", newline="") as stream:
            rows = list(csv.DictReader(stream))
        reconciliation = {
            "days": len(rows),
            "non_reconciled": sum(row["is_reconciled"].lower() != "true" for row in rows),
            "rejected": sum(int(row.get("rejected_count") or 0) for row in rows),
        }
    conf = run.get("conf") or {}
    return {
        "state": run["state"],
        "scenario": RECOVERY_SCENARIO if kind == "recovery" else conf.get("validation_scenario"),
        "source_run_id": conf.get("source_run_id") if kind == "sandbox" else None,
        "tasks": [{"id": task["task_id"], "state": task["state"]} for task in tasks],
        "reports": list(reports),
        "reconciliation": reconciliation,
    }


@router.get("/operations/{kind}/{run_id}/reports/{name}")
def download_report(kind: RunKind, run_id: str, name: ReportName) -> FileResponse:
    run, tasks = run_details(kind, run_id)
    path = available_reports(kind, run, tasks).get(name)
    if path is None:
        raise HTTPException(404, "Rapport Gold indisponible pour cette exécution.")
    return FileResponse(path, media_type="text/csv", filename=path.name)
