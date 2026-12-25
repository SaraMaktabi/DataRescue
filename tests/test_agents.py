import importlib

import pytest

from src.agents import agents
from src.agents.workflow import run_agents

INCIDENT = {"task": "silver_clean", "error": "Missing column amount"}


def diagnosis(action="rename_column", confidence=0.95, evidence=None, review=False):
    return agents.DiagnosisResult(
        cause="amount renommée", confidence=confidence, evidence=evidence or ["transaction_amount observée"],
        recommended_action=action, suggested_solution="Renommer la colonne source.",
        requires_human_review=review,
    )


def test_diagnosis_is_structured_and_model_can_be_mocked(monkeypatch):
    expected = diagnosis()
    monkeypatch.setattr(agents, "ask_ollama", lambda *args, **kwargs: (expected, "local"))
    assert agents.diagnosis_agent(INCIDENT) == expected


def test_supervisor_allows_preparation(monkeypatch):
    monkeypatch.setattr(agents, "ask_ollama", lambda *args, **kwargs: (diagnosis(), "local"))
    decision = agents.supervisor_agent(INCIDENT, diagnosis())
    assert decision.decision == "recovery"
    assert decision.action_compatible is True


def test_supervisor_requires_review_for_low_confidence():
    assert agents.supervisor_agent(INCIDENT, diagnosis(confidence=0.4)).decision == "human_review"


def test_workflow_has_no_recovery_on_human_review(monkeypatch):
    monkeypatch.setattr(agents, "ask_ollama", lambda *args, **kwargs: (diagnosis(review=True), "local"))
    assert run_agents(INCIDENT)["recovery"] is None


def test_incompatible_action_requires_review_and_skips_recovery(monkeypatch):
    diagnosis_result = agents.DiagnosisResult(
        cause="nested payload serialization failure", confidence=0.95,
        evidence=["Nested payload could not be serialized."],
        recommended_action="rename_column",
        suggested_solution="Normaliser ou aplatir la structure imbriquée.",
        requires_human_review=False,
    )
    monkeypatch.setattr(agents, "ask_ollama", lambda *args, **kwargs: (diagnosis_result, "local"))
    monkeypatch.setattr(agents, "recovery_agent", lambda *_: pytest.fail("Recovery Agent ne doit pas être appelé."))
    result = run_agents({"error": "nested payload serialization failure"})
    assert result["supervisor"]["action_compatible"] is False
    assert result["supervisor"]["decision"] == "human_review"
    assert result["diagnosis"]["suggested_solution"]
    assert result["recovery"] is None


@pytest.mark.parametrize(("action", "llm_text"), [
    ("increase_memory", "Aplatir le payload pour limiter la memory utilisée (OOM)."),
    ("retry_source", "Augmenter le timeout de connection."),
    ("deduplicate", "Retirer les doublons."),
    ("rename_column", "Missing column: colonne manquante."),
])
def test_llm_text_cannot_validate_its_own_action(action, llm_text):
    self_validating = agents.DiagnosisResult(
        cause=llm_text, confidence=0.95, evidence=[llm_text],
        recommended_action=action, suggested_solution=llm_text, requires_human_review=False,
    )
    decision = agents.supervisor_agent({"error": "nested payload serialization failure"}, self_validating)
    assert (decision.decision, decision.action_compatible) == ("human_review", False)


@pytest.mark.parametrize(("action", "facts"), [
    ("increase_memory", {"error": "java.lang.OutOfMemoryError: Java heap space"}),
    ("retry_source", {"error": "Connection timeout"}),
    ("deduplicate", {"error": "échec", "evidence": {"error_code": "duplicate_transactions"}}),
    ("rename_column", {"error": "échec", "evidence": {"error_code": "missing_columns"}}),
])
def test_recorded_facts_validate_a_compatible_action(action, facts):
    decision = agents.supervisor_agent(facts, diagnosis(action=action))
    assert (decision.decision, decision.action_compatible) == ("recovery", True)


def test_low_confidence_and_missing_evidence_are_incompatible():
    low_confidence = agents.supervisor_agent(INCIDENT, diagnosis(confidence=0.4))
    no_evidence = agents.supervisor_agent(INCIDENT, diagnosis().model_copy(update={"evidence": []}))
    assert (low_confidence.decision, low_confidence.action_compatible) == ("human_review", False)
    assert (no_evidence.decision, no_evidence.action_compatible) == ("human_review", False)


def test_legacy_diagnosis_and_supervisor_payloads_remain_readable():
    parsed_diagnosis = agents.DiagnosisResult.model_validate({
        "cause": "amount renommée", "confidence": 0.9,
        "evidence": ["transaction_amount observée"],
        "recommended_action": "rename_column", "requires_human_review": False,
    })
    parsed_supervisor = agents.SupervisorDecision.model_validate({
        "decision": "human_review", "reason": "ancien format",
    })
    assert parsed_diagnosis.suggested_solution == ""
    assert parsed_supervisor.action_compatible is False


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


@pytest.mark.parametrize(("answer", "expected"), [(75, 0.75), (0.75, 0.75), (1, 1), (5, 0.05)])
def test_confidence_given_as_a_percentage_is_converted(answer, expected):
    assert diagnosis(confidence=answer).confidence == expected


@pytest.mark.parametrize("answer", [-1, 101])
def test_confidence_out_of_range_is_still_refused(answer):
    with pytest.raises(ValueError):
        diagnosis(confidence=answer)


def test_model_can_only_choose_an_action_supported_by_the_facts(monkeypatch):
    schemas = []

    def answer(schema, *args, **kwargs):
        schemas.append(schema.model_json_schema()["properties"]["recommended_action"])
        return diagnosis(action="human_review", review=True), "local"

    monkeypatch.setattr(agents, "ask_ollama", answer)
    agents.diagnosis_agent({"error": "[Errno 28] No space left on device"})
    agents.diagnosis_agent({"error": "The read operation timed out"})
    assert schemas[0]["const"] == "human_review"
    assert schemas[1]["enum"] == ["retry_source", "human_review"]
