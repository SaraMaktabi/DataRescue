"""Applique la règle R1 aux indices collectés lors d'un échec Airflow."""

from functools import lru_cache
from pathlib import Path

import yaml
from pydantic import BaseModel, StrictBool, StrictStr, ValidationError

RULES_FILE = Path(__file__).resolve().parents[2] / "config" / "diagnostic_rules.yaml"


class Rule(BaseModel):
    id: str
    label: str
    error_code: str
    probable_cause: str
    proposed_action: str
    validation: str


class SchemaEvidence(BaseModel):
    error_code: StrictStr
    expected_columns: list[StrictStr]
    observed_columns: list[StrictStr]
    missing_columns: list[StrictStr]
    case_sensitive: StrictBool = True


@lru_cache(maxsize=1)
def load_rule() -> Rule:
    data = yaml.safe_load(RULES_FILE.read_text(encoding="utf-8"))
    return Rule.model_validate(data["r1"])


def diagnose_schema(evidence: object) -> dict | None:
    if not isinstance(evidence, dict):
        return None
    try:
        columns = SchemaEvidence.model_validate(evidence)
    except ValidationError:
        return None

    rule = load_rule()
    if columns.error_code != rule.error_code:
        return None
    normalize = str if columns.case_sensitive else str.lower
    expected = {normalize(column) for column in columns.expected_columns}
    observed = {normalize(column) for column in columns.observed_columns}
    missing = expected - observed
    if not missing or missing != {normalize(column) for column in columns.missing_columns}:
        return None

    return {
        **rule.model_dump(exclude={"error_code"}),
        "missing_columns": columns.missing_columns,
        "expected_columns": columns.expected_columns,
        "observed_columns": columns.observed_columns,
    }
