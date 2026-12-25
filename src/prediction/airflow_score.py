"""Scoring Silver avant exécution, sans dépendre de la disponibilité du modèle."""

import calendar
import json
import logging
from datetime import datetime, timezone
from pathlib import Path

from src.collector.airflow_events import INCIDENTS_DIR, write_run_record
from src.pipeline.validation import validation_case
from src.prediction.generate_history import FEATURE_COLUMNS
from src.prediction.portable_xgboost import ARTIFACT, PortableXGBoost
from src.prediction.memory_risk import memory_prediction
from src.prediction.risk_reasons import explain_alert

PREDICTIONS_DIR = INCIDENTS_DIR.with_name("airflow_predictions")
log = logging.getLogger(__name__)


def previous_results(dag_id: str, run_id: str, task_id: str, before: datetime,
                     directory: Path, scenario: str | None = None) -> list[dict]:
    results = []
    for path in directory.glob("*.json"):
        try:
            row = json.loads(path.read_text(encoding="utf-8"))
            if (row["dag_id"], row["task_id"]) != (dag_id, task_id) or row["run_id"] == run_id:
                continue
            if row.get("validation_scenario") != scenario:
                continue
            if row["status"] not in {"success", "failed"} or not row["ended_at"]:
                continue
            ended_at = datetime.fromisoformat(row["ended_at"])
            if ended_at < before:
                results.append((ended_at, row["run_id"], row))
        except (OSError, ValueError, KeyError, TypeError):
            log.warning("Dossier Airflow ignoré : %s", path.name)
    return [row for _, _, row in sorted(results, key=lambda entry: entry[:2])]


def score_silver(metrics: dict | None, dag_id: str, run_id: str, task_id: str,
                 logical_date: datetime, *, artifact: Path = ARTIFACT,
                 incidents_dir: Path = INCIDENTS_DIR,
                 output_dir: Path = PREDICTIONS_DIR,
                 scenario: str | None = None) -> Path:
    now = datetime.now(timezone.utc)
    day = logical_date.date()
    history = previous_results(dag_id, run_id, task_id, now, incidents_dir, scenario)
    previous = history[-1] if history else None
    features = dict.fromkeys(FEATURE_COLUMNS)
    features.update(
        task_id="silver_clean",
        is_month_end=int(day.day == calendar.monthrange(day.year, day.month)[1]),
        is_payday=int(day.day == 25),  # Même hypothèse que dans le simulateur.
        day_of_week=day.weekday(),
        previous_duration_s=previous.get("duration_seconds") if previous else None,
        previous_failed=int(previous["status"] == "failed") if previous else None,
        history_count=len(history),
    )
    if metrics:
        features.update(input_rows=metrics.get("bronze_count"), file_size_mb=metrics.get("file_size_mb"),
                        input_null_rate_pct=metrics.get("input_null_rate_pct"))
    record = {
        "schema_version": 1,
        "dag_id": dag_id, "run_id": run_id, "task_id": task_id,
        "scoring_mode": "observation",
        "features": features,
        "status": "unavailable",
        "failure_score": None, "threshold": None, "alert": None, "error": None,
    }
    if scenario:
        record["validation_scenario"] = scenario
    if metrics and scenario and (memory := memory_prediction(metrics, scenario)):
        record["memory"] = memory
    try:
        if features["input_rows"] is None:
            raise ValueError("Mesures Bronze indisponibles.")
        model = PortableXGBoost(artifact)
        score = model.score(features)
        record.update(status="scored", failure_score=score, threshold=model.threshold,
                      alert=score >= model.threshold, model_sha256=model.model_sha256)
    except Exception as exc:
        # Un problème de prédiction ne doit pas être interprété comme une absence de risque.
        log.warning("Prédiction Silver indisponible : %s", exc)
        record["error"] = f"{type(exc).__name__}: {exc}"[:1200]
    memory = record.get("memory")
    if record["alert"] or (memory and memory["alert"]):
        try:
            # Sous le seuil XGBoost, seule la prévision mémoire justifie l'alerte.
            contributions = model.contributions(features) if record["alert"] else {}
            record.update(explain_alert(contributions, features, (metrics or {}).get("null_columns") or {}, memory))
        except Exception as exc:
            log.warning("Causes du risque indisponibles : %s", exc)
    record["scored_at"] = datetime.now(timezone.utc).isoformat()
    return write_run_record(record, output_dir)


def predict_silver(**context) -> None:
    bronze_task_id = context.get("bronze_task_id", "bronze_ingest")
    target_task_id = context.get("target_task_id", "silver_clean")
    task = context["ti"]
    try:
        path = score_silver(task.xcom_pull(task_ids=bronze_task_id), task.dag_id,
                            task.run_id, target_task_id, context["logical_date"],
                            scenario=validation_case(context))
        log.info("Résultat de prédiction Silver enregistré dans %s", path)
    except Exception:
        log.exception("Impossible d'archiver le score Silver. La clôture continue.")
