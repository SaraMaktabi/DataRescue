"""Atomic persistence for one proposal-only agent analysis per incident."""

import json
import os
from pathlib import Path
from tempfile import NamedTemporaryFile

from src.collector.airflow_events import run_record_path


def save_agent_analysis(analysis: dict, directory: Path) -> Path:
    """Write an analysis atomically under its complete Airflow identity."""
    identity = (analysis.get("dag_id"), analysis.get("run_id"), analysis.get("task_id"))
    if any(not isinstance(value, str) or not value for value in identity):
        raise ValueError("L’analyse agent doit avoir une identité Airflow complète.")
    directory.mkdir(parents=True, exist_ok=True)
    destination = run_record_path(directory, *identity)
    temporary = None
    try:
        with NamedTemporaryFile(dir=directory, suffix=".tmp", delete=False, mode="w", encoding="utf-8") as stream:
            temporary = Path(stream.name)
            json.dump(analysis, stream, ensure_ascii=False, indent=2)
            stream.write("\n")
        os.replace(temporary, destination)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
    return destination


def load_agent_analysis(directory: Path, dag_id: str, run_id: str, task_id: str) -> dict:
    """Read and validate one analysis by its complete Airflow identity."""
    path = run_record_path(directory, dag_id, run_id, task_id)
    try:
        analysis = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise ValueError("Analyse agents introuvable.") from exc
    expected = {"dag_id": dag_id, "run_id": run_id, "task_id": task_id}
    if not isinstance(analysis, dict) or any(analysis.get(key) != value for key, value in expected.items()):
        raise ValueError("Analyse agents introuvable.")
    return analysis
