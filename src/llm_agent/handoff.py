"""Sélectionne les faits à transmettre lors d'une passation d'incident."""

import json
import os
from typing import Literal

from pydantic import BaseModel, Field

from src.llm_agent.diagnosis import DiagnosisUnavailable, ask_ollama

Fact = Literal["reconciliation", "recovery", "validation", "observation", "cause"]


class HandoffSelection(BaseModel):
    facts: list[Fact] = Field(min_length=1, max_length=3)


def select_facts(facts: dict[Fact, str], status: str) -> tuple[list[str], str | None]:
    model = os.getenv("PREVYN_HANDOFF_MODEL") or "qwen2.5:1.5b"
    try:
        selection, model = ask_ollama(HandoffSelection, [
            {"role": "system", "content": (
                "You prepare an operations handoff. Select up to three fact IDs from the supplied facts. "
                "Put the fact that explains the current status first. Prioritize reconciliation "
                "when it blocks a recovery, then the latest recovery or validation. Use only supplied IDs. "
                'Example output: {"facts":["reconciliation","observation"]}.'
            )},
            {"role": "user", "content": json.dumps({"status": status, "facts": facts}, ensure_ascii=False)},
        ], max_tokens=80, model=model)
        ranked = [fact for fact in dict.fromkeys(selection.facts) if fact in facts]
        if ranked:
            return [facts[fact] for fact in ranked], model
    except DiagnosisUnavailable:
        pass
    return list(facts.values())[:3], None
