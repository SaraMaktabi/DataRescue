import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from src.api.airflow_runs import list_runs


class AirflowRunsTests(unittest.TestCase):
    def test_merges_partial_results_and_keeps_dags_separate(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            scores, incidents = root / "scores", root / "incidents"
            scores.mkdir()
            incidents.mkdir()

            demo = {"dag_id": "datarescue_collector_demo", "task_id": "silver_schema_demo"}
            real = {"dag_id": "datarescue_daily_close", "task_id": "silver_clean"}
            prediction = {"status": "scored", "scored_at": "2026-11-30T12:00:00Z",
                          "failure_score": 0.543, "alert": True}
            result = {"status": "failed", "collected_at": "2026-11-30T12:01:00Z",
                      "ended_at": "2026-11-30T12:01:00Z", "error": {
                          "message": "amount absent", "evidence": {
                              "error_code": "missing_columns",
                              "expected_columns": ["amount", "timestamp"],
                              "observed_columns": ["amount_renamed", "timestamp"],
                              "missing_columns": ["amount"],
                          },
                      }}

            (scores / "demo.json").write_text(json.dumps(demo | prediction | {"run_id": "same"}))
            (scores / "real.json").write_text(json.dumps(real | prediction | {"run_id": "same"}))
            (incidents / "demo.json").write_text(json.dumps(demo | result | {"run_id": "same"}))
            (incidents / "old.json").write_text(json.dumps(demo | result | {"run_id": "old"}))
            (incidents / "invalid.json").write_text("invalid json")

            rows = {(row["source"], row["run_id"]): row for row in list_runs(scores, incidents)}
            self.assertEqual(len(rows), 3)
            self.assertEqual(rows["demo", "same"]["prediction"]["failure_score"], 0.543)
            self.assertEqual(rows["demo", "same"]["result"]["error"]["message"], "amount absent")
            self.assertEqual(rows["demo", "same"]["diagnosis"]["id"], "R1")
            self.assertEqual(rows["demo", "same"]["diagnosis"]["missing_columns"], ["amount"])
            self.assertIsNone(rows["pipeline", "same"]["result"])
            self.assertIsNone(rows["demo", "old"]["prediction"])

            newer = prediction | {"scored_at": "2026-11-30T12:02:00Z"}
            (scores / "demo.json").write_text(json.dumps(demo | newer | {"run_id": "same"}))
            rows = {(row["source"], row["run_id"]): row for row in list_runs(scores, incidents)}
            self.assertIsNone(rows["demo", "same"]["result"])
            self.assertIsNone(rows["demo", "same"]["diagnosis"])

            result["error"]["evidence"]["observed_columns"] = ["AMOUNT", "timestamp"]
            result["error"]["evidence"]["case_sensitive"] = False
            (incidents / "demo.json").write_text(json.dumps(demo | result | {
                "run_id": "same", "ended_at": "2026-11-30T12:03:00Z",
            }))
            rows = {(row["source"], row["run_id"]): row for row in list_runs(scores, incidents)}
            self.assertEqual(rows["demo", "same"]["result"]["status"], "failed")
            self.assertIsNone(rows["demo", "same"]["diagnosis"])
