import json
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from src.collector.airflow_events import write_run_record
from src.pipeline.silver.schema import null_rates
from src.prediction.airflow_score import score_silver
from src.prediction.risk_reasons import WATCH, explain_alert


FEATURES = {
    "input_rows": 1000, "previous_failed": 0, "previous_duration_s": None, "arrival_delay_min": None,
    "is_month_end": 0, "is_payday": 1, "day_of_week": 4, "history_count": 2,
}


class AirflowScoreTests(unittest.TestCase):
    def test_empty_optional_columns_are_normal(self):
        rates = null_rates({"amount": 0, "account_id": 0, "errors": 984, "zip": 115}, 1000)
        self.assertEqual(rates, {"input_null_rate_pct": 0.0, "null_columns": {}})
        rates = null_rates({"amount": 80, "account_id": 10, "errors": 984}, 1000)
        self.assertEqual(rates, {"input_null_rate_pct": 8.0, "null_columns": {"amount": 8.0, "account_id": 1.0}})
        self.assertIsNone(null_rates({}, 0)["input_null_rate_pct"])

    def test_alert_lists_measured_causes_and_first_useful_action(self):
        result = explain_alert(
            {"is_payday": 2.0, "input_null_rate_pct": 1.5, "arrival_delay_min": 0.5, "input_rows": -1.0, "base": -3},
            FEATURES, {"amount": 8.0},
        )
        self.assertEqual([reason["id"] for reason in result["reasons"]], ["calendar", "quality"])
        self.assertIn("jour de paie", result["reasons"][0]["text"])
        self.assertIn("amount (8 %)", result["reasons"][1]["text"])
        self.assertIn("valeurs vides", result["proposed_action"])

    def test_alert_without_correctable_cause_does_not_invent_an_action(self):
        self.assertEqual(explain_alert({"day_of_week": 1.0}, FEATURES, {})["proposed_action"], WATCH)

    def test_explanation_failure_keeps_the_alert(self):
        with TemporaryDirectory() as directory, patch("src.prediction.airflow_score.PortableXGBoost") as model_class:
            model = model_class.return_value
            model.score.return_value, model.threshold, model.model_sha256 = 0.9, 0.1, "test"
            model.contributions.side_effect = RuntimeError
            path = score_silver(
                {"bronze_count": 1}, "dag", "run", "silver_clean", datetime.now(timezone.utc),
                incidents_dir=Path(directory) / "incidents", output_dir=Path(directory) / "scores",
            )
            event = json.loads(path.read_text(encoding="utf-8"))
        self.assertTrue(event["alert"])
        self.assertNotIn("reasons", event)

    def test_score_joins_collector_key_and_excludes_current_run(self):
        dag, current, task = "datarescue_daily_close", "current", "silver_clean"
        now = datetime.now(timezone.utc)
        with TemporaryDirectory() as directory:
            root = Path(directory)
            incidents = root / "incidents"
            predictions = root / "scores"
            result = {
                "dag_id": dag, "task_id": task, "status": "failed",
                "ended_at": (now - timedelta(hours=2)).isoformat(),
                "duration_seconds": 7,
            }
            write_run_record(result | {"run_id": "previous"}, incidents)
            write_run_record(result | {
                "run_id": "validation", "validation_scenario": "missing_amount",
                "ended_at": (now - timedelta(hours=1)).isoformat(), "duration_seconds": 99,
            }, incidents)
            current_result = write_run_record(
                result | {"run_id": current, "duration_seconds": 999}, incidents,
            )
            with patch("src.prediction.airflow_score.PortableXGBoost") as model_class:
                model = model_class.return_value
                model.score.return_value = 0.2
                model.threshold = 0.1
                model.model_sha256 = "test"
                path = score_silver(
                    {"bronze_count": 100, "file_size_mb": 2, "input_null_rate_pct": 3},
                    dag, current, task, now, incidents_dir=incidents, output_dir=predictions,
                )
            self.assertEqual(path.name, current_result.name)
            event = json.loads(path.read_text(encoding="utf-8"))
            self.assertEqual(event["status"], "scored")
            self.assertTrue(event["alert"])
            self.assertEqual(event["features"]["input_rows"], 100)
            self.assertEqual(event["features"]["previous_duration_s"], 7)
            self.assertEqual(event["features"]["history_count"], 1)
            self.assertIsNone(event["features"]["arrival_delay_min"])

    def test_missing_artifact_records_unavailable_instead_of_no_alert(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            with patch("src.prediction.airflow_score.PortableXGBoost", side_effect=FileNotFoundError):
                path = score_silver(
                    {"bronze_count": 1}, "dag", "run", "silver_clean", datetime.now(timezone.utc),
                    incidents_dir=root / "incidents", output_dir=root / "scores",
                )
            event = json.loads(path.read_text(encoding="utf-8"))
            self.assertEqual(event["status"], "unavailable")
            self.assertIsNone(event["failure_score"])
            self.assertIsNone(event["alert"])
