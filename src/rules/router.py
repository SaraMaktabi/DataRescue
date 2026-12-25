"""Route les incidents vers les règles déterministes déjà disponibles."""

from collections.abc import Callable

from src.rules.amounts import diagnose_amounts
from src.rules.duplicates import diagnose_duplicates
from src.rules.memory import diagnose_memory
from src.rules.reconciliation import diagnose_reconciliation
from src.rules.schema_diagnosis import diagnose_schema
from src.rules.source import diagnose_source

DIAGNOSTIC_RULES: list[Callable[[object], dict | None]] = [
    diagnose_schema,
    diagnose_duplicates,
    diagnose_source,
    diagnose_memory,
    diagnose_amounts,
    diagnose_reconciliation,
]


def classify_incident(record: dict) -> dict:
    """Return the first matching deterministic rule, without invoking an LLM."""
    error = record.get("error") if isinstance(record, dict) else None
    evidence = error.get("evidence") if isinstance(error, dict) else None
    for diagnose in DIAGNOSTIC_RULES:
        diagnosis = diagnose(evidence)
        if diagnosis:
            return {"known": True, "rule": diagnosis["id"], "diagnosis": diagnosis}
    return {
        "known": False,
        "rule": None,
        "diagnosis": None,
    }
