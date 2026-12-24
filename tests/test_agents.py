import importlib

import pytest

from src.agents import agents
from src.agents.workflow import run_agents

INCIDENT = {"task": "silver_clean", "error": "Missing column amount"}


def diagnosis(action="rename_column", confidence=0.95, evidence=None, review=False):
    return agents.DiagnosisResult(
        cause="amount renommée", confidence=confidence, evidence=evidence or ["transaction_amount observée"],
        recommended_action=action, requires_human_review=review,
    )


def test_diagnosis_is_structured_and_model_can_be_mocked(monkeypatch):
    expected = diagnosis()
    monkeypatch.setattr(agents, "ask_ollama", lambda *args, **kwargs: (expected, "local"))
    assert agents.diagnosis_agent(INCIDENT) == expected


def test_supervisor_allows_preparation(monkeypatch):
    monkeypatch.setattr(agents, "ask_ollama", lambda *args, **kwargs: (diagnosis(), "local"))
    assert agents.supervisor_agent(INCIDENT, diagnosis()).decision == "recovery"


def test_supervisor_requires_review_for_low_confidence():
    assert agents.supervisor_agent(INCIDENT, diagnosis(confidence=0.4)).decision == "human_review"


def test_workflow_has_no_recovery_on_human_review(monkeypatch):
    monkeypatch.setattr(agents, "ask_ollama", lambda *args, **kwargs: (diagnosis(review=True), "local"))
    assert run_agents(INCIDENT)["recovery"] is None


def test_recovery_rejects_unsafe_plan():
    with pytest.raises(ValueError):
        agents.validate_recovery_plan({"action": "drop_table", "parameters": {}, "reason": "x",
                                       "requires_sandbox": True, "requires_human_approval": True})


def test_recovery_requires_both_controls():
    with pytest.raises(ValueError):
        agents.validate_recovery_plan({"action": "rename_column", "parameters": {}, "reason": "x",
                                       "requires_sandbox": False, "requires_human_approval": True})


def test_recovery_rejects_command_like_parameters():
    with pytest.raises(ValueError):
        agents.validate_recovery_plan({"action": "rename_column", "parameters": {"source": "x; rm -rf"},
                                       "reason": "x", "requires_sandbox": True, "requires_human_approval": True})


def test_model_configuration(monkeypatch):
    monkeypatch.setenv("DATARESCUE_AGENT_MODEL", "qwen2.5:7b")
    # config is intentionally read at import time; a fresh module models the
    # same process-level behavior used by the application.
    from src.agents import config
    importlib.reload(config)
    assert config.AGENT_MODEL == "qwen2.5:7b"
