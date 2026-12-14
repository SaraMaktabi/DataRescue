"""The three constrained agents used to reason about a collected incident.

Agents only return validated proposals. They never execute SQL, shell, Python,
Spark, Delta Lake changes, or Airflow operations.
"""

import json
import re
from typing import Literal

from pydantic import BaseModel, Field

from src.agents.config import AGENT_MODEL
from src.llm_agent.diagnosis import ask_ollama

AllowedAction = Literal[
    "rename_column", "deduplicate", "increase_memory", "retry_source",
    "human_review", "stop_pipeline",
]


class DiagnosisResult(BaseModel):
    cause: str = Field(min_length=1)
    confidence: float = Field(ge=0, le=1)
    evidence: list[str]
    recommended_action: AllowedAction
    requires_human_review: bool


class SupervisorDecision(BaseModel):
    decision: Literal["recovery", "human_review"]
    reason: str = Field(min_length=1)


class RecoveryPlan(BaseModel):
    action: AllowedAction
    parameters: dict[str, str]
    reason: str = Field(min_length=1)
    requires_sandbox: Literal[True]
    requires_human_approval: Literal[True]


_SUSPICIOUS_PARAMETER = re.compile(
    r"(?:[;&|`$<>\\]|\b(?:python|python3|bash|sh|shell|spark|sql|select|insert|update|delete|drop|exec|eval)\b)",
    re.IGNORECASE,
)


def _incident_json(incident: dict) -> str:
    return json.dumps(incident, ensure_ascii=False, sort_keys=True, default=str)


def diagnosis_agent(incident: dict) -> DiagnosisResult:
    """Analyze only the already-collected incident evidence."""
    result, _ = ask_ollama(DiagnosisResult, [
        {"role": "system", "content": (
            "Tu es le Diagnosis Agent de DataRescue. Analyse uniquement l'incident fourni. "
            "N'invente aucune preuve. Si les preuves manquent, choisis human_review. "
            "Actions autorisées uniquement: rename_column, deduplicate, increase_memory, "
            "retry_source, human_review, stop_pipeline. Réponds selon le JSON Schema."
        )},
        {"role": "user", "content": _incident_json(incident)},
    ], max_tokens=256, model=AGENT_MODEL)
    # This deterministic guard prevents an overconfident model response when
    # the caller supplied no useful incident evidence at all.
    if not incident or not result.evidence:
        return result.model_copy(update={
            "recommended_action": "human_review",
            "requires_human_review": True,
        })
    return result


def supervisor_agent(incident: dict, diagnosis: DiagnosisResult | dict) -> SupervisorDecision:
    """Allow preparation of a plan only when the diagnosis is sufficiently supported."""
    parsed = diagnosis if isinstance(diagnosis, DiagnosisResult) else DiagnosisResult.model_validate(diagnosis)
    if (
        parsed.requires_human_review
        or parsed.confidence < 0.7
        or not parsed.evidence
        or parsed.recommended_action not in AllowedAction.__args__
    ):
        return SupervisorDecision(decision="human_review", reason="Les preuves ou la confiance sont insuffisantes.")
    return SupervisorDecision(
        decision="recovery",
        reason="Le diagnostic est étayé; seul un plan soumis à sandbox et approbation peut être préparé.",
    )


def validate_recovery_plan(plan: RecoveryPlan | dict) -> RecoveryPlan:
    """Apply the non-LLM safety checks required for every proposed plan."""
    parsed = plan if isinstance(plan, RecoveryPlan) else RecoveryPlan.model_validate(plan)
    if parsed.action not in AllowedAction.__args__:
        raise ValueError("Action de récupération non autorisée.")
    if parsed.action in {"human_review", "stop_pipeline"}:
        raise ValueError("Cette action ne constitue pas un plan de récupération exécutable.")
    for key, value in parsed.parameters.items():
        if not key or _SUSPICIOUS_PARAMETER.search(key) or _SUSPICIOUS_PARAMETER.search(value):
            raise ValueError("Paramètre de récupération suspect ou exécutable.")
    if parsed.requires_sandbox is not True or parsed.requires_human_approval is not True:
        raise ValueError("Sandbox et approbation humaine sont obligatoires.")
    return parsed


def recovery_agent(incident: dict, diagnosis: DiagnosisResult | dict) -> RecoveryPlan:
    """Prepare an allow-listed plan; never execute it."""
    parsed = diagnosis if isinstance(diagnosis, DiagnosisResult) else DiagnosisResult.model_validate(diagnosis)
    plan, _ = ask_ollama(RecoveryPlan, [
        {"role": "system", "content": (
            "Tu es le Recovery Agent. Prépare uniquement un plan parmi rename_column, deduplicate, "
            "increase_memory ou retry_source. Les parameters sont de simples chaînes de données, "
            "jamais du code, SQL, shell, Spark ou commandes. requires_sandbox et "
            "requires_human_approval doivent être true. Réponds selon le JSON Schema."
        )},
        {"role": "user", "content": _incident_json({"incident": incident, "diagnosis": parsed.model_dump()})},
    ], max_tokens=256, model=AGENT_MODEL)
    return validate_recovery_plan(plan)
