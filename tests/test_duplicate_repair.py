from uuid import UUID

import pytest

from src.api import airflow_operations
from src.collector.airflow_events import write_run_record
from src.pipeline.silver.sandbox import duplicate_repair_diagnosis, repair_plan
from src.rules.duplicates import DuplicateTransactions


@pytest.mark.parametrize("conflicts", [0, 1])
def test_only_identical_copies_can_be_sent_to_sandbox(tmp_path, conflicts):
    error = DuplicateTransactions(1, conflicts)
    write_run_record({
        "dag_id": "datarescue_daily_close", "task_id": "silver_clean", "run_id": "duplicates",
        "validation_scenario": "imported_csv", "status": "failed",
        "error": {"evidence": error.diagnostic_evidence},
    }, tmp_path)
    assert duplicate_repair_diagnosis(tmp_path, "duplicates")["conflicting_ids"] == conflicts
    if conflicts:
        with pytest.raises(ValueError, match="conflictuel"):
            repair_plan(tmp_path, "duplicates", True, None, "deduplicate")
    else:
        assert repair_plan(tmp_path, "duplicates", True, None, "deduplicate")["repair_kind"] == "deduplicate"


def test_duplicate_sandbox_submits_the_explicit_action(monkeypatch):
    monkeypatch.setattr(airflow_operations, "repair_plan", lambda *_: {})
    monkeypatch.setattr(airflow_operations, "launch", lambda kind, request_id, conf, user: conf)
    request = airflow_operations.SandboxLaunch(
        request_id=UUID(int=1), source_run_id="duplicates", confirm_mapping=True, repair_kind="deduplicate",
    )
    assert airflow_operations.launch_sandbox(request, None)["repair_kind"] == "deduplicate"
