"""Rapproche les scores et les résultats enregistrés par le DAG Airflow."""

import logging
from datetime import datetime
from pathlib import Path
from typing import Literal, TypeVar

from pydantic import AwareDatetime, BaseModel, HttpUrl, TypeAdapter, ValidationError

from src.pipeline.recovery import (
    APPROVALS_DB,
    COMPLETION_TASK,
    PREPARE_TASK,
    RECOVERY_DAG_ID,
    RecoveryApproval,
    list_recovery_approvals,
)
from src.pipeline.silver.sandbox import (
    AMOUNT_ALIASES,
    SANDBOX_DAG_ID,
    SandboxValidation,
    amount_candidates,
)
from src.rules.duplicates import diagnose_duplicates
from src.rules.reconciliation import diagnose_reconciliation
from src.rules.schema_diagnosis import diagnose_schema

log = logging.getLogger(__name__)
AwareDatetimeAdapter = TypeAdapter(AwareDatetime)
SOURCES = {
    "datarescue_collector_demo": "demo",
    "datarescue_reconciliation_demo": "demo",
    "datarescue_daily_close": "pipeline",
    SANDBOX_DAG_ID: "sandbox",
    RECOVERY_DAG_ID: "recovery",
}


class RunKey(BaseModel):
    dag_id: str
    run_id: str
    task_id: str
    validation_scenario: Literal[
        "nominal", "missing_amount", "full_gold", "gold_balanced", "gold_mismatch", "schema_recovery", "imported_csv",
        "memory_pressure", "memory_safe",
    ] | None = None

    def key(self) -> tuple[str, str, str]:
        return self.dag_id, self.run_id, self.task_id


class Prediction(RunKey):
    scored_at: AwareDatetime
    status: Literal["scored", "unavailable"]
    failure_score: float | None = None
    threshold: float | None = None
    alert: bool | None = None
    memory: dict | None = None


class ExecutionError(BaseModel):
    message: str
    evidence: object = None


class Result(RunKey):
    collected_at: AwareDatetime
    started_at: AwareDatetime | None = None
    ended_at: AwareDatetime | None = None
    status: Literal["success", "failed"]
    log_url: HttpUrl | None = None
    error: ExecutionError | None = None
    sandbox_validation: SandboxValidation | None = None
    source_run_id: str | None = None


Record = TypeVar("Record", bound=RunKey)


def read_records(directory: Path, schema: type[Record]) -> list[Record]:
    records = []
    for path in sorted(directory.glob("*.json")):
        try:
            records.append(schema.model_validate_json(path.read_bytes()))
        except (OSError, ValidationError):
            log.warning("Dossier Airflow illisible ignoré : %s", path.name)
    return records


def list_runs(predictions_dir: Path, incidents_dir: Path) -> list[dict]:
    predictions = {
        row.key(): row for row in sorted(read_records(predictions_dir, Prediction), key=lambda r: r.scored_at)
    }
    results = {
        row.key(): row for row in sorted(read_records(incidents_dir, Result), key=lambda r: r.collected_at)
    }
    runs: list[tuple[datetime, dict]] = []
    for dag_id, run_id, task_id in predictions.keys() | results.keys():
        if dag_id not in SOURCES:
            continue
        key = dag_id, run_id, task_id
        prediction, result = predictions.get(key), results.get(key)
        if prediction and result and prediction.scored_at > (result.ended_at or result.collected_at):
            # Le résultat précédent ne décrit pas la nouvelle tentative.
            result = None
        timestamps = [value for value in (prediction.scored_at if prediction else None,
                                          result.collected_at if result else None) if value is not None]
        evidence = result.error.evidence if result and result.status == "failed" and result.error else None
        diagnosis = diagnose_reconciliation(evidence) or diagnose_schema(evidence) or diagnose_duplicates(evidence)
        if isinstance(evidence, dict) and evidence.get("error_code") == "simulated_memory_pressure":
            try:
                observed = AwareDatetimeAdapter.validate_python(evidence.get("observed_at"))
            except ValidationError:
                observed = None
            memory = prediction.memory if prediction else None
            lead = (observed - prediction.scored_at).total_seconds() if observed and prediction and memory and memory.get("alert") else None
            diagnosis = {
                "id": "MEM", "label": "Pression mémoire simulée",
                "probable_cause": "Le pic simulé dépasse le budget mémoire configuré pour Silver.",
                "proposed_action": "Revoir le budget mémoire ou fractionner la charge avant de relancer.",
                "validation": "Comparer le budget et la charge, puis vérifier le résultat du prochain run.",
                "peak_mb": evidence.get("peak_mb"), "budget_mb": evidence.get("budget_mb"),
                "lead_seconds": lead if lead is not None and lead >= 0 else None,
            }
        if diagnosis is None and SOURCES.get(dag_id) == "pipeline" and result and result.status == "failed" and result.error:
            diagnosis = {
                "id": "UNKNOWN", "label": "Incident non couvert par les règles",
                "probable_cause": result.error.message,
                "proposed_action": "Analyser les preuves avec les agents locaux.",
                "validation": "Toute action proposée doit rester soumise à une revue humaine.",
            }
        if diagnosis and diagnosis["id"] == "R1":
            candidates = amount_candidates(diagnosis, result.validation_scenario) if result else []
            diagnosis["amount_candidates"] = candidates
            diagnosis["suggested_amount_columns"] = [
                column for column in candidates if column.lower() in AMOUNT_ALIASES
            ]
        runs.append((max(timestamps), {
            "dag_id": dag_id, "run_id": run_id, "task_id": task_id,
            "source": SOURCES[dag_id],
            "validation_scenario": (prediction.validation_scenario if prediction else None)
            or (result.validation_scenario if result else None),
            "prediction": prediction.model_dump(
                mode="json", exclude={"dag_id", "run_id", "task_id", "validation_scenario"},
            )
            if prediction else None,
            "result": result.model_dump(
                mode="json", exclude={"dag_id": True, "run_id": True, "task_id": True,
                                      "validation_scenario": True,
                                      "error": {"evidence"}},
            ) if result else None,
            "diagnosis": diagnosis,
        }))
    runs.sort(key=lambda pair: (pair[0], pair[1]["run_id"], pair[1]["dag_id"], pair[1]["task_id"]),
              reverse=True)
    return [run for _, run in runs]


def attach_recovery_status(rows: list[dict], approvals: dict[str, RecoveryApproval]) -> None:
    recovery_tasks: dict[str, list[dict]] = {}
    for row in rows:
        if row["dag_id"] == RECOVERY_DAG_ID and row["result"]:
            recovery_tasks.setdefault(row["run_id"], []).append(row)

    status_by_source = {}
    for approval in approvals.values():
        tasks = recovery_tasks.get(approval.run_id, [])
        failures = [task for task in tasks if task["result"]["status"] == "failed"]
        succeeded = {task["task_id"] for task in tasks if task["result"]["status"] == "success"}
        if any((task["diagnosis"] or {}).get("id") == "R7" for task in failures):
            status = "refused"
        elif failures:
            status = "failed"
        elif COMPLETION_TASK in succeeded:
            status = "completed"
        elif PREPARE_TASK in succeeded:
            status = "prepared"
        else:
            status = "submitted" if approval.submitted_at else "approved"
        key = approval.sandbox.source_run_id, approval.sandbox.bronze_version
        status_by_source[key] = {
            "run_id": approval.run_id,
            "sandbox_run_id": approval.sandbox_run_id,
            "approved_by": approval.approved_by,
            "approved_at": approval.approved_at.isoformat(),
            "status": status,
            "backup_created": PREPARE_TASK in succeeded,
        }

    for row in rows:
        result = row["result"]
        sandbox = result["sandbox_validation"] if row["dag_id"] == SANDBOX_DAG_ID and result else None
        if sandbox:
            row["recovery"] = status_by_source.get((sandbox["source_run_id"], sandbox["bronze_version"]))


def collected_runs(root: Path, approvals_db: Path = APPROVALS_DB) -> list[dict]:
    rows = list_runs(root / "data" / "airflow_predictions", root / "data" / "incidents")
    attach_recovery_status(rows, list_recovery_approvals(approvals_db))
    return rows
