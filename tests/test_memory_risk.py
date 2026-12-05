from src.api.airflow_runs import list_runs
from src.collector.airflow_events import write_run_record
from src.prediction.memory_risk import memory_prediction


def test_same_input_raises_an_alert_only_with_the_small_budget():
    metrics = {"bronze_count": 4, "file_size_mb": 0.001}
    assert memory_prediction(metrics, "memory_pressure")["alert"]
    assert not memory_prediction(metrics, "memory_safe")["alert"]
    assert memory_prediction(metrics, "imported_csv") is None


def test_memory_lead_uses_observed_failure_and_archived_score(tmp_path):
    identity = {"dag_id": "datarescue_daily_close", "run_id": "memory-demo", "task_id": "silver_clean"}
    write_run_record({
        **identity, "status": "unavailable", "scored_at": "2026-12-05T10:00:00Z",
        "memory": {"alert": True},
    }, tmp_path / "predictions")
    write_run_record({
        **identity, "status": "failed", "collected_at": "2026-12-05T10:03:00Z",
        "error": {"message": "memory", "evidence": {
            "error_code": "simulated_memory_pressure", "observed_at": "2026-12-05T10:00:12Z",
            "peak_mb": 48, "budget_mb": 16,
        }},
    }, tmp_path / "incidents")
    diagnosis = list_runs(tmp_path / "predictions", tmp_path / "incidents")[0]["diagnosis"]
    assert diagnosis["id"] == "MEM"
    assert diagnosis["lead_seconds"] == 12
