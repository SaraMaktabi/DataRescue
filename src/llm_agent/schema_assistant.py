"""Propose une action R1 à partir des métadonnées observées dans Airflow."""

import os
from typing import Literal

from pydantic import BaseModel

from src.llm_agent.diagnosis import ask_ollama
from src.pipeline.silver.sandbox import AMOUNT_ALIASES, EXPECTED_COLUMN, amount_candidates


class SchemaAssessment(BaseModel):
    decision: Literal["sandbox", "insufficient"]
    source_column: str | None


class DuplicateAssessment(BaseModel):
    decision: Literal["sandbox", "insufficient"]


def plan_duplicate_repair(diagnosis: dict) -> dict:
    if diagnosis["conflicting_ids"]:
        return {**diagnosis, "decision": "review", "model": None}
    assessment, model = ask_ollama(DuplicateAssessment, [
        {"role": "system", "content": (
            "Select the next action: exact copies -> sandbox; conflicting rows -> insufficient. "
            'Reply JSON only. Example input exact copies, answer {"decision":"sandbox"}.'
        )},
        {"role": "user", "content": "Exact copies. Validate removal on a copy."},
    ], max_tokens=32, model=os.getenv("PREVYN_AGENT_MODEL", "qwen2.5:0.5b"))
    return {**diagnosis, "decision": assessment.decision, "model": model}


def plan_schema_repair(diagnosis: dict) -> dict:
    candidates = amount_candidates(diagnosis, diagnosis["source_scenario"])
    recognized = [column for column in candidates if column.lower() in AMOUNT_ALIASES]
    evidence = {
        "missing_columns": diagnosis["missing_columns"],
        "candidates": candidates,
        "recognized_columns": recognized,
        "target_column": EXPECTED_COLUMN,
    }
    if len(recognized) > 1:
        return {**evidence, "decision": "clarify", "source_column": None, "model": None}
    if not recognized:
        return {**evidence, "decision": "insufficient", "source_column": None, "model": None}

    assessment, model = ask_ollama(SchemaAssessment, [
        {"role": "system", "content": (
            "Select the allowed next action from verified evidence. If amount is absent and there is exactly "
            "one recognized candidate, return decision sandbox and copy that candidate exactly into source_column. "
            "Otherwise return insufficient and null. Example: missing amount; candidate txn_amount -> "
            '{"decision":"sandbox","source_column":"txn_amount"}.'
        )},
        {"role": "user", "content": f"Missing column: amount. Only recognized candidate: {recognized[0]}."},
    ], max_tokens=64, model=os.getenv("PREVYN_AGENT_MODEL", "qwen2.5:0.5b"))
    if assessment.decision == "sandbox" and assessment.source_column == recognized[0]:
        return {**evidence, "decision": "sandbox", "source_column": recognized[0], "model": model}
    return {**evidence, "decision": "insufficient", "source_column": None, "model": model}
