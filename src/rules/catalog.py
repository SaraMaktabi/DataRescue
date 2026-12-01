"""Catalogue des messages et actions proposées par les règles."""

from functools import lru_cache
from pathlib import Path

import yaml
from pydantic import BaseModel

RULES_FILE = Path(__file__).resolve().parents[2] / "config" / "diagnostic_rules.yaml"


class Rule(BaseModel):
    id: str
    label: str
    error_code: str
    probable_cause: str
    proposed_action: str
    validation: str


@lru_cache(maxsize=1)
def load_catalog() -> dict[str, Rule]:
    data = yaml.safe_load(RULES_FILE.read_text(encoding="utf-8"))
    return {key: Rule.model_validate(rule) for key, rule in data.items()}
