import pytest

from src.llm_agent import schema_assistant


def diagnosis(*columns):
    return {"missing_columns": ["amount"], "observed_columns": list(columns), "source_scenario": "imported_csv"}


@pytest.mark.parametrize(("columns", "decision"), [
    (("transaction_amount", "montant"), "clarify"),
    (("unknown_total",), "insufficient"),
])
def test_uncertain_schemas_never_request_a_model_decision(monkeypatch, columns, decision):
    def unexpected(*args, **kwargs):
        pytest.fail("Le modèle ne doit pas arbitrer une correspondance incertaine.")

    monkeypatch.setattr(schema_assistant, "ask_ollama", unexpected)
    plan = schema_assistant.plan_schema_repair(diagnosis(*columns))
    assert plan["decision"] == decision
    assert plan["source_column"] is None


@pytest.mark.parametrize(("source_column", "decision"), [
    ("transaction_amount", "sandbox"),
    ("merchant_id", "insufficient"),
])
def test_model_can_only_propose_the_recognized_observed_column(monkeypatch, source_column, decision):
    assessment = schema_assistant.SchemaAssessment(decision="sandbox", source_column=source_column)
    monkeypatch.setattr(schema_assistant, "ask_ollama", lambda *args, **kwargs: (assessment, "local"))
    plan = schema_assistant.plan_schema_repair(diagnosis("transaction_amount", "merchant_id"))
    assert plan["decision"] == decision
    assert plan["source_column"] == (source_column if decision == "sandbox" else None)
