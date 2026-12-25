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
    # Explanatory text only. It is never interpreted or executed.
    suggested_solution: str = ""
    requires_human_review: bool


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
    enough on its own: the incident facts, diagnosis and proposed explanation
    must contain a recognizable failure family for the candidate action.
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

    compatibility = _action_compatibility(incident, parsed)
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


def _action_compatibility(incident: dict, diagnosis: DiagnosisResult) -> str | None:
    """Return a compatibility reason, or ``None`` when compatibility is unknown.

    This is a small allow-list of incident families rather than a broad
    keyword-to-action table. Text is used only for classification; the
    suggested solution remains explanatory data and is never executed.
    """
    text = " ".join(
        str(value) for value in (
            incident.get("error", ""), incident.get("evidence", ""),
            diagnosis.cause, diagnosis.evidence, diagnosis.suggested_solution,
        )
    ).lower()
    action = diagnosis.recommended_action
    families = {
        "rename_column": ((), ("missing column", "missing_columns", "colonne manquante", "column missing")),
        "deduplicate": (("duplicate", "duplicates", "doublon", "doublons"), ()),
        "retry_source": (("source unavailable", "source unavailable", "transient", "timeout", "connection", "indisponible"), ()),
        "increase_memory": (("memory pressure", "out of memory", "oom", "mémoire", "memory"), ()),
    }
    keywords, extra_keywords = families.get(action, ((), ()))
    if any(keyword in text for keyword in (*keywords, *extra_keywords)):
        return f"La panne observée correspond à {action} et l'action proposée est cohérente avec les preuves."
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
