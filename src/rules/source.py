"""Règle R3 : fichier source absent ou sans transaction."""

from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ValidationError

from src.rules.catalog import load_catalog


class SourceEvidence(BaseModel):
    error_code: str
    reason: Literal["missing", "empty"]
    source: str


class SourceUnavailable(FileNotFoundError):
    def __init__(self, source: Path, reason: Literal["missing", "empty"]):
        super().__init__(f"Fichier source {'introuvable' if reason == 'missing' else 'sans transaction'} : {source}")
        self.diagnostic_evidence = {"error_code": "source_unavailable", "reason": reason, "source": source.name}


def check_source(path: Path) -> None:
    """Exige un fichier avec un en-tête et au moins une ligne de données."""
    if not path.is_file():
        raise SourceUnavailable(path, "missing")
    with path.open("rb") as stream:
        filled = (line for line in stream if line.strip())
        if next(filled, None) is None or next(filled, None) is None:
            raise SourceUnavailable(path, "empty")


def diagnose_source(evidence: object) -> dict | None:
    try:
        source = SourceEvidence.model_validate(evidence)
    except ValidationError:
        return None
    rule = load_catalog()["r3"]
    if source.error_code != rule.error_code:
        return None
    state = "est absent" if source.reason == "missing" else "ne contient aucune transaction"
    return {
        **rule.model_dump(exclude={"error_code"}),
        "probable_cause": f"Le fichier source {source.source} {state}.",
        "reason": source.reason, "source": source.source,
    }
