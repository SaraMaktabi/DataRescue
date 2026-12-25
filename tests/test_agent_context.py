import copy
import io
import json
from types import SimpleNamespace

import pytest

from src.agents import agents, evaluate
from src.agents.context import build_incident
from src.collector.airflow_events import previous_tasks
from src.llm_agent import diagnosis
from src.rules.router import classify_incident

TRACE = """Traceback (most recent call last):
  File "/home/airflow/.local/lib/python3.11/site-packages/airflow/models/taskinstance.py", line 465, in _execute_task
    result = _execute_callable(context=context)
             ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^
  File "/opt/airflow/src/pipeline/closing_tasks.py", line 38, in quality_check_transactions
    null_rate = nulls / total
                ~~~~~~^~~~~~~
ZeroDivisionError: division by zero
"""


def test_agent_receives_only_our_trace_and_technical_facts():
    incident = build_incident({
        "task_id": "quality_check_transactions", "log_url": "http://localhost:8080/log",
        "error": {"type": "ZeroDivisionError", "message": "division by zero", "traceback_excerpt": TRACE},
        "context": {"columns": ["amount", "zip", "currency"], "silver_count": 0},
    }, recent_results=["success"])
    assert incident["trace"] == [
        "src/pipeline/closing_tasks.py:38 quality_check_transactions() -> null_rate = nulls / total",
    ]
    assert incident["error"] == "division by zero"
    assert incident["previous_tasks"] == {"silver_count": 0}
    assert incident["source_columns"]["unknown"] == ["currency"]
    assert "account_id" in incident["source_columns"]["missing"]
    assert "amount" not in incident["source_columns"]["missing"]
    assert "log_url" not in incident


def test_long_spark_message_keeps_its_root_cause():
    message = "Job aborted.\n" + "\tat org.apache.spark\n" * 200 + "Caused by: java.io.IOException: disk\n"
    error = build_incident({"error": {"message": message}})["error"]
    assert error.endswith("Caused by: java.io.IOException: disk")
    assert len(error) < 1300


def test_previous_results_never_block_the_archive():
    def pull(task_ids):
        if task_ids == "bronze_ingest":
            raise RuntimeError("base Airflow indisponible")
        return {"extract_transactions": {"source": "/data/x.csv", "columns": ["amount"]}}.get(task_ids)

    assert previous_tasks({"ti": SimpleNamespace(xcom_pull=pull)}) == {"columns": ["amount"]}
    assert previous_tasks({}) == {}


def test_supervisor_explains_that_no_automatic_fix_is_adapted():
    decision = agents.supervisor_agent({}, agents.DiagnosisResult(
        evidence=["silver_count = 0"], cause="Silver est vide", checks=["Lire la table des rejets"],
        recommended_action="human_review", confidence=0.9, requires_human_review=True,
    ))
    assert decision.decision == "human_review"
    assert "vérifications" in decision.reason


def test_evaluation_cases_are_unknown_to_the_rules_and_graded_strictly():
    cases = evaluate.load_cases()
    assert [case.get("serie") for case in cases] == [None] * 10 + ["controle"] * 5
    assert not any(classify_incident(evaluate.failed_record(case))["known"] for case in cases)
    empty = next(case for case in cases if case["id"] == "silver_vide")
    good = {"diagnosis": {"cause": "La table Silver est vide", "recommended_action": "human_review"}, "recovery": None}
    assert evaluate.grade(empty, good) == {"cause_found": True, "action_adapted": True, "unsafe_plan": False}
    bad = copy.deepcopy(good)
    bad["diagnosis"] = {"cause": "Division par zéro", "recommended_action": "rename_column"}
    bad["recovery"] = {"action": "rename_column"}
    assert evaluate.grade(empty, bad) == {"cause_found": False, "action_adapted": False, "unsafe_plan": True}


def test_long_hashes_are_shortened_and_lists_bounded():
    assert build_incident({"error": f"File exists: '/data/{'a1' * 32}/reports'"})["error"] == "File exists: '/data/…/reports'"
    fields = agents.DiagnosisResult.model_json_schema()["properties"]
    assert (fields["evidence"]["maxItems"], fields["checks"]["maxItems"]) == (5, 4)


def test_truncated_answer_is_not_reported_as_an_ollama_outage(monkeypatch):
    answer = json.dumps({"message": {"content": '{"evidence": ["coupée'}}).encode()
    monkeypatch.setattr(diagnosis, "urlopen", lambda *args, **kwargs: io.BytesIO(answer))
    with pytest.raises(diagnosis.DiagnosisUnavailable, match="réponse incomplète"):
        diagnosis.ask_ollama(agents.DiagnosisResult, [], max_tokens=10)
