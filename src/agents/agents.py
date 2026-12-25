"""The three constrained agents used to reason about a collected incident.

Agents only return validated proposals. They never execute SQL, shell, Python,
Spark, Delta Lake changes, or Airflow operations.
"""

import json
import re
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, create_model, field_validator

from src.agents.config import AGENT_MODEL
from src.llm_agent.diagnosis import ask_ollama

AllowedAction = Literal[
    "rename_column", "deduplicate", "increase_memory", "retry_source",
    "human_review", "stop_pipeline",
]


def _answer_schema(schema: dict) -> None:
    """Contraintes du modèle seulement : tout remplir, en listes courtes."""
    schema["required"] = list(schema["properties"])
    schema["properties"]["evidence"]["maxItems"] = 5
    schema["properties"]["checks"]["maxItems"] = 4


class DiagnosisResult(BaseModel):
    # Le modèle répond dans cet ordre : relever les preuves avant de conclure.
    model_config = ConfigDict(json_schema_extra=_answer_schema)

    evidence: list[str]
    cause: str = Field(min_length=1)
    # Vérifications pour une personne. Texte seul, jamais exécuté.
    checks: list[str] = Field(default=[], max_length=6)
    recommended_action: AllowedAction
    # Explanatory text only. It is never interpreted or executed.
    suggested_solution: str = ""
    confidence: float = Field(ge=0, le=1)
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


DIAGNOSIS_PROMPT = """Tu es le Diagnosis Agent de DataRescue. Le pipeline Airflow lit un CSV, l'écrit dans Bronze avec Spark et Delta, le nettoie dans Silver, le résume dans Gold, puis exporte des rapports CSV.
Trouve la cause de la panne avec les seuls indices fournis :
- error_type et error : l'erreur levée ;
- trace : les lignes de notre code, la dernière est l'instruction qui a échoué ;
- previous_tasks : compteurs des tâches déjà réussies ;
- source_columns : missing liste les colonnes obligatoires absentes de la source, unknown celles qui n'y sont pas d'habitude. Deux listes vides : les colonnes sont normales.
Champs de la réponse, en français :
- evidence : les indices utiles, avec leur valeur exacte. N'invente rien.
- cause : ce qui a provoqué l'erreur. Explique-la avec les indices, ne traduis pas seulement le message.
- checks : 2 à 4 vérifications précises qu'une personne peut faire.
- recommended_action : rename_column seulement si une colonne attendue manque et porte un autre nom ; deduplicate seulement si des identifiants sont répétés ; increase_memory seulement si la mémoire est dépassée ; retry_source seulement si la source est injoignable ou trop lente ; dans tous les autres cas, human_review.
- suggested_solution : la correction à envisager par une personne. Ce texte n'est jamais exécuté.
- confidence : nombre entre 0 et 1.
- requires_human_review : true si l'action est human_review."""
# Une réponse coupée est inutilisable : la limite doit rester au-dessus des réponses habituelles.
AGENT_LIMITS = {"max_tokens": 1000, "context_tokens": 4096, "timeout": 300}


def _incident_json(incident: dict) -> str:
    return json.dumps(incident, ensure_ascii=False, sort_keys=True, default=str)


def diagnosis_agent(incident: dict) -> DiagnosisResult:
    """Analyze only the already-collected incident evidence."""
    # Le modèle ne peut choisir qu'un correctif confirmé par les faits enregistrés.
    choices = (*compatible_actions(incident), "human_review")
    schema = create_model("DiagnosisResult", __base__=DiagnosisResult, recommended_action=(Literal[choices], ...))
    result, _ = ask_ollama(schema, [
        {"role": "system", "content": DIAGNOSIS_PROMPT},
        {"role": "user", "content": _incident_json(incident)},
    ], model=AGENT_MODEL, **AGENT_LIMITS)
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
    if parsed.recommended_action in {"human_review", "stop_pipeline"}:
        return SupervisorDecision(
            decision="human_review", action_compatible=False,
            reason="Aucun correctif automatique n'est adapté. Une personne doit suivre les vérifications proposées.",
        )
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
    if action in compatible_actions(incident):
        return f"Les faits enregistrés par Airflow correspondent à l'action {action}."
    return None


def compatible_actions(incident: dict) -> list[str]:
    facts = f"{incident.get('error', '')} {incident.get('evidence', '')}".lower()
    families = {
        "rename_column": ("missing column", "missing_columns", "colonne manquante", "column missing"),
        "deduplicate": ("duplicate", "doublon"),
        "retry_source": ("source unavailable", "transient", "timeout", "timed out", "connection", "indisponible"),
        "increase_memory": ("memory", "mémoire", "oom"),
    }
    return [action for action, keywords in families.items() if any(keyword in facts for keyword in keywords)]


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
    ], model=AGENT_MODEL, **AGENT_LIMITS)
    return validate_recovery_plan(plan)
