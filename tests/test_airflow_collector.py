import json
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace

from src.collector.airflow_events import collect_task_result
from src.pipeline.silver.schema import SILVER_COLUMNS, SilverSchemaError, validate_silver_schema


class AirflowCollectorTests(unittest.TestCase):
    def test_result_keeps_run_identifiers_and_replaces_previous_record(self):
        start = datetime(2026, 11, 30, 10, tzinfo=timezone.utc)
        task = SimpleNamespace(
            dag_id="datarescue_daily_close", run_id="manual__test", task_id="silver_clean",
            start_date=start, end_date=start + timedelta(seconds=5), duration=None,
            log_url="http://localhost:8080/log",
        )
        context = {"task_instance": task}
        with TemporaryDirectory() as directory:
            output = Path(directory)
            path = collect_task_result(context, "success", output)
            success = json.loads(path.read_text(encoding="utf-8"))
            self.assertEqual(success["status"], "success")
            self.assertEqual(success["duration_seconds"], 5)
            self.assertIsNone(success["error"])
            self.assertEqual((success["dag_id"], success["run_id"], success["task_id"]),
                             (task.dag_id, task.run_id, task.task_id))
            self.assertEqual(success["log_url"], task.log_url)

            columns = ["amount_renamed" if name == "amount" else name for name in SILVER_COLUMNS]
            try:
                validate_silver_schema(columns)
            except SilverSchemaError as error:
                failed_path = collect_task_result(context | {"exception": error}, "failed", output)
            else:
                self.fail("Le schéma de test doit échouer")

            self.assertEqual(failed_path, path)
            self.assertEqual(list(output.iterdir()), [path])
            failure = json.loads(path.read_text(encoding="utf-8"))
            self.assertEqual(failure["status"], "failed")
            self.assertEqual(failure["error"]["type"], "SilverSchemaError")
            self.assertIn("amount", failure["error"]["message"])
            self.assertIn("validate_silver_schema", failure["error"]["traceback_excerpt"])
            self.assertEqual(failure["error"]["evidence"]["missing_columns"], ["amount"])
            self.assertIn("amount_renamed", failure["error"]["evidence"]["observed_columns"])

    def test_schema_accepts_extra_columns_and_respects_spark_case_setting(self):
        validate_silver_schema([*SILVER_COLUMNS, "currency"])
        uppercase = [column.upper() for column in SILVER_COLUMNS]
        validate_silver_schema(uppercase, case_sensitive=False)
        with self.assertRaises(SilverSchemaError):
            validate_silver_schema(uppercase)
