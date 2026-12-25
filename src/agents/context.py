"""Prépare les indices techniques envoyés aux agents, sans aucune transaction."""

import re

from src.pipeline.silver.schema import OPTIONAL_SOURCE_COLUMNS, SILVER_COLUMNS

FRAME = re.compile(r'File "[^"]*?/((?:src|dags)/[^"]+)", line (\d+), in (\S+)\n[ \t]+(.+)')
MESSAGE_LIMIT = 1200
HASH = re.compile(r"\b[0-9a-f]{32,}\b")


def project_trace(excerpt: str | None) -> list[str]:
    """Garde les lignes de notre code : celles d'Airflow et de Spark n'aident pas."""
    return [f"{path}:{line} {function}() -> {code.strip()[:160]}"
            for path, line, function, code in FRAME.findall(excerpt or "")]


def short_message(message: str) -> str:
    message = HASH.sub("…", message)
    if len(message) <= MESSAGE_LIMIT:
        return message
    # Spark met la cause réelle à la fin d'un long message.
    causes = [line.strip()[:300] for line in message[MESSAGE_LIMIT:].splitlines() if line.startswith("Caused by")]
    return "\n".join([message[:MESSAGE_LIMIT], *causes[-3:]])


def build_incident(record: dict, *, recent_results: list[str] | None = None,
                   prediction: dict | None = None) -> dict:
    error = record.get("error")
    details = error if isinstance(error, dict) else {"message": str(error or "")}
    previous = dict(record.get("context") or {})
    columns = previous.pop("columns", None)
    incident = {
        "task_id": record.get("task_id"),
        "validation_scenario": record.get("validation_scenario"),
        "error_type": details.get("type"),
        "error": short_message(str(details.get("message") or "")),
        "evidence": details.get("evidence"),
        "trace": project_trace(details.get("traceback_excerpt")),
        "duration_seconds": record.get("duration_seconds"),
        "previous_tasks": previous,
        "recent_results": recent_results,
        "prediction": prediction,
    }
    if columns:
        # La comparaison est faite ici : le modèle ne doit pas prendre une colonne normale pour une anomalie.
        known = {*SILVER_COLUMNS, *OPTIONAL_SOURCE_COLUMNS}
        incident["source_columns"] = {
            "missing": [name for name in SILVER_COLUMNS if name not in columns],
            "unknown": [name for name in columns if name not in known],
        }
    return {key: value for key, value in incident.items() if value not in (None, [], {}, "")}
