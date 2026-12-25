"""Analyse après exécution à partir d’indices vérifiés par le dashboard."""

import json
from typing import Literal, TypeVar
from urllib.error import URLError
from urllib.request import Request, urlopen

from pydantic import BaseModel, ValidationError

from src.agents.config import AGENT_MODEL, OLLAMA_HOST


class Assessment(BaseModel):
    conclusion: Literal["supported", "undetermined"]


class DiagnosisUnavailable(RuntimeError):
    pass


AssessmentType = TypeVar("AssessmentType", bound=BaseModel)


def ask_ollama(schema: type[AssessmentType], messages: list[dict], *, max_tokens: int,
               model: str | None = None, context_tokens: int = 1024, timeout: int = 120) -> tuple[AssessmentType, str]:
    # An explicit model remains supported for the existing assistants. New
    # agents use the single shared DATARESCUE_AGENT_MODEL setting.
    model = model or AGENT_MODEL
    host = OLLAMA_HOST.rstrip("/")
    body = {
        "model": model,
        "stream": False,
        "think": False,
        "format": schema.model_json_schema(),
        "options": {"temperature": 0, "num_ctx": context_tokens, "num_predict": max_tokens},
        "messages": messages,
    }
    request = Request(
        f"{host}/api/chat", data=json.dumps(body).encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )
    try:
        with urlopen(request, timeout=timeout) as response:
            content = json.load(response)["message"]["content"]
        return schema.model_validate_json(content), model
    except TimeoutError as exc:
        raise DiagnosisUnavailable("Ollama n’a pas répondu à temps. Réessaie dans un instant.") from exc
    except ValidationError as exc:
        raise DiagnosisUnavailable("Le modèle a donné une réponse incomplète. Relance l’analyse.") from exc
    except (URLError, KeyError, TypeError, ValueError) as exc:
        raise DiagnosisUnavailable("Analyse LLM indisponible. Vérifie Ollama et le modèle configuré.") from exc


def analyze(task: str, diagnosis: dict | None) -> dict:
    undetermined = {"cause": "Cause indéterminée", "evidence": None, "check": None}
    if diagnosis is None:
        return undetermined

    context = {key: diagnosis[key] for key in ("cause", "evidence", "check")}
    assessment, model = ask_ollama(Assessment, [
        {
            "role": "system",
            "content": (
                "Tu aides à analyser une panne simulée après exécution. "
                "Évalue si la mesure étaye la cause proposée par la règle du simulateur. "
                "Un indice cohérent suffit, même sans preuve certaine ni logs. "
                "Repères du simulateur : un pic mémoire égal à la limite étaye une pression mémoire, "
                "un retard d’arrivée d’au moins 18 minutes étaye un retard de la source, "
                "un taux de valeurs manquantes supérieur à 2 % étaye un problème de qualité. "
                "Si un de ces repères correspond à la cause et à la mesure fournies, réponds supported. "
                "Si la mesure est insuffisante ou incohérente avec la cause, réponds undetermined."
            ),
        },
        {"role": "user", "content": json.dumps({"task": task, **context}, ensure_ascii=False)},
    ], max_tokens=32)

    if assessment.conclusion == "undetermined":
        return {**undetermined, "model": model}
    return {
        "cause": context["cause"], "evidence": context["evidence"],
        "check": context["check"], "model": model,
    }
