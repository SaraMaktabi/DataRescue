"""The three constrained agents used to reason about a collected incident.

Agents only return validated proposals. They never execute SQL, shell, Python,
Spark, Delta Lake changes, or Airflow operations.
"""

import json
import re
from typing import Literal

from pydantic import BaseModel, Field, field_validator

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
    # Explanatory text only. It is never interpreted or executed.
    suggested_solution: str = ""
    requires_human_review: bool

    @field_validator("confidence", mode="before")
    @classmethod
    def percentage_to_ratio(cls, value: object) -> object:
        """Les petits modèles locaux répondent souvent 75 au lieu de 0.75."""
        if isinstance(value, (int, float)) and 1 < value <= 100:
            return value / 100
        return value


class SupervisorDecision(BaseModel):
    decision: Literal["recovery", "human_review"]
    # Default keeps old in-memory/persisted decision payloads readable.
    action_compatible: bool = False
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
            "retry_source, human_review, stop_pipeline. Fournis aussi suggested_solution, "
            "qui est uniquement un texte explicatif et ne doit jamais être exécuté. "
            "confidence est un nombre entre 0 et 1, par exemple 0.6. "
            "Réponds selon le JSON Schema."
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
    """Allow a recovery proposal only for a supported, compatible action.

    Compatibility is deliberately conservative. The LLM's confidence is not
    enough on its own: the facts recorded by Airflow must contain a
    recognizable failure family for the candidate action.
    """
    parsed = diagnosis if isinstance(diagnosis, DiagnosisResult) else DiagnosisResult.model_validate(diagnosis)
    if (
        parsed.requires_human_review
        or parsed.confidence < 0.7
        or not parsed.evidence
        or parsed.recommended_action not in AllowedAction.__args__
    ):
        return SupervisorDecision(
            decision="human_review", action_compatible=False,
            reason="Les preuves ou la confiance sont insuffisantes.",
        )

    compatibility = _action_compatibility(incident, parsed.recommended_action)
    if compatibility is None:
        return SupervisorDecision(
            decision="human_review", action_compatible=False,
            reason=(
                f"{parsed.recommended_action} ne correspond pas de façon suffisamment certaine "
                "à la panne observée."
            ),
        )
    return SupervisorDecision(
        decision="recovery", action_compatible=True,
        reason=compatibility,
    )


def _action_compatibility(incident: dict, action: str) -> str | None:
    """Return a compatibility reason, or ``None`` when compatibility is unknown.

    Only the recorded error and evidence are searched. Text written by the LLM
    is excluded, otherwise it could validate its own recommendation.
    """
    facts = f"{incident.get('error', '')} {incident.get('evidence', '')}".lower()
    families = {
        "rename_column": ("missing column", "missing_columns", "colonne manquante", "column missing"),
        "deduplicate": ("duplicate", "doublon"),
        "retry_source": ("source unavailable", "transient", "timeout", "connection", "indisponible"),
        "increase_memory": ("memory", "mémoire", "oom"),
    }
    if any(keyword in facts for keyword in families.get(action, ())):
        return f"Les faits enregistrés par Airflow correspondent à l'action {action}."
    return None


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
