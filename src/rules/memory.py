"""Règle R4 : dépassement mémoire réel de Spark ou simulé par l'atelier."""

import re

from pydantic import BaseModel, FiniteFloat, ValidationError

from src.rules.catalog import load_catalog

SIMULATED_ERROR_CODE = "simulated_memory_pressure"
OUT_OF_MEMORY = re.compile(r"\bOutOfMemoryError\b|GC overhead limit exceeded")


class MemoryEvidence(BaseModel):
    error_code: str
    peak_mb: FiniteFloat | None = None
    budget_mb: FiniteFloat | None = None


def memory_evidence(error: object) -> dict | None:
    """Reconnaît une erreur mémoire Java dans une exception sans preuve structurée."""
    if isinstance(error, MemoryError) or OUT_OF_MEMORY.search(str(error)):
        return {"error_code": load_catalog()["r4"].error_code}
    return None


def diagnose_memory(evidence: object) -> dict | None:
    try:
        memory = MemoryEvidence.model_validate(evidence)
    except ValidationError:
        return None
    rule = load_catalog()["r4"]
    simulated = memory.error_code == SIMULATED_ERROR_CODE
    if not simulated and memory.error_code != rule.error_code:
        return None
    diagnosis = {
        **rule.model_dump(exclude={"error_code"}),
        "peak_mb": memory.peak_mb, "budget_mb": memory.budget_mb, "lead_seconds": None,
    }
    if simulated:
        diagnosis["label"] = "Pression mémoire simulée"
        diagnosis["probable_cause"] = "Le pic simulé dépasse le budget mémoire configuré pour Silver."
    return diagnosis
