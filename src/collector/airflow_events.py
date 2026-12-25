"""Archive les résultats de tâches Airflow en JSON sur le volume de données."""

from __future__ import annotations

import hashlib
import json
import logging
import os
from datetime import datetime, timezone
from pathlib import Path
from tempfile import NamedTemporaryFile
from traceback import TracebackException

from src.pipeline.validation import validation_case
from src.rules.memory import memory_evidence

INCIDENTS_DIR = Path(__file__).resolve().parents[2] / "data" / "incidents"
log = logging.getLogger(__name__)


def collect_task_result(context: dict, status: str, output_dir: Path | None = None, *,
                        sandbox_validation: dict | None = None, source_run_id: str | None = None) -> Path:
    """Archive le résultat final d'une tâche, avec ses identifiants de corrélation."""
    task = context["task_instance"]
    start, end = task.start_date, task.end_date
    error = context.get("exception") if status == "failed" else None
    details = None
    if error is not None:
        trace = (
            "".join(TracebackException.from_exception(error, limit=-8).format(chain=False))
            if isinstance(error, BaseException) else None
        )
        details = {
            "type": type(error).__name__,
            "message": str(error)[:4000],
            "traceback_excerpt": trace[-6000:] if trace else None,
        }
        evidence = getattr(error, "diagnostic_evidence", None) or memory_evidence(error)
        if evidence is not None:
            details["evidence"] = evidence

    event = {
        "schema_version": 1,
        "dag_id": task.dag_id,
        "run_id": task.run_id,
        "task_id": task.task_id,
        "status": status,
        "started_at": start.isoformat() if start else None,
        "ended_at": end.isoformat() if end else None,
        "duration_seconds": (end - start).total_seconds() if start and end else task.duration,
        "log_url": task.log_url,
        "error": details,
        "collected_at": datetime.now(timezone.utc).isoformat(),
    }
    if status == "failed" and (previous := previous_tasks(context)):
        event["context"] = previous
    if scenario := validation_case(context):
        event["validation_scenario"] = scenario
    if sandbox_validation is not None:
        event["sandbox_validation"] = sandbox_validation
    if source_run_id:
        event["source_run_id"] = source_run_id
    directory = INCIDENTS_DIR if output_dir is None else output_dir
    destination = write_run_record(event, directory)
    log.info("Résultat Airflow %s/%s/%s (%s) enregistré dans %s",
             task.dag_id, task.run_id, task.task_id, status, destination)
    return destination


PREVIOUS_RESULTS = {
    "extract_transactions": ("columns",),
    "bronze_ingest": ("bronze_count", "input_null_rate_pct"),
    "silver_clean": ("silver_count", "rejected_count"),
}


def previous_tasks(context: dict) -> dict:
    """Colonnes et compteurs déjà publiés par les tâches réussies de la même exécution."""
    ti, facts = context.get("ti"), {}
    if ti is None:
        return facts
    for task_id, keys in PREVIOUS_RESULTS.items():
        try:
            result = ti.xcom_pull(task_ids=task_id)
        except Exception:  # noqa: BLE001 - un indice absent ne doit jamais empêcher l'archivage
            log.warning("Résultat de %s indisponible pour le dossier.", task_id)
            continue
        if isinstance(result, dict):
            facts |= {key: result[key] for key in keys if result.get(key) is not None}
    return facts


def write_run_record(event: dict, directory: Path) -> Path:
    """Écrit atomiquement un JSON nommé à partir des identifiants Airflow."""
    destination = run_record_path(directory, event["dag_id"], event["run_id"], event["task_id"])
    directory.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with NamedTemporaryFile(dir=directory, suffix=".tmp", delete=False, mode="w",
                                encoding="utf-8") as stream:
            temporary = Path(stream.name)
            json.dump(event, stream, ensure_ascii=False, indent=2)
            stream.write("\n")
        os.replace(temporary, destination)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
    return destination


def run_record_path(directory: Path, dag_id: str, run_id: str, task_id: str) -> Path:
    key = json.dumps([dag_id, run_id, task_id]).encode("utf-8")
    return directory / f"{hashlib.sha256(key).hexdigest()}.json"


def collect_success(context: dict) -> None:
    collect_task_result(context, "success")


def collect_failure(context: dict) -> None:
    collect_task_result(context, "failed")
