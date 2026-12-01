"""Rapproche les scores et les résultats enregistrés par le DAG Airflow."""

import logging
from datetime import datetime
from pathlib import Path
from typing import Literal, TypeVar

from pydantic import AwareDatetime, BaseModel, HttpUrl, ValidationError

from src.pipeline.silver.sandbox import SandboxValidation
from src.rules.reconciliation import diagnose_reconciliation
from src.rules.schema_diagnosis import diagnose_schema

log = logging.getLogger(__name__)
SOURCES = {
    "datarescue_collector_demo": "demo",
    "datarescue_reconciliation_demo": "demo",
    "datarescue_daily_close": "pipeline",
    "datarescue_schema_repair_sandbox": "sandbox",
}


class RunKey(BaseModel):
    dag_id: str
    run_id: str
    task_id: str
    validation_scenario: Literal["nominal", "missing_amount", "full_gold"] | None = None

    def key(self) -> tuple[str, str, str]:
        return self.dag_id, self.run_id, self.task_id


class Prediction(RunKey):
    scored_at: AwareDatetime
    status: Literal["scored", "unavailable"]
    failure_score: float | None = None
    threshold: float | None = None
    alert: bool | None = None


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
        diagnosis = diagnose_reconciliation(evidence) or diagnose_schema(evidence)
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
