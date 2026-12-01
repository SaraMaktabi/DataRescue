import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from src.collector.airflow_events import write_run_record
from src.pipeline.silver.sandbox import repair_evidence
from src.pipeline.silver.schema import SILVER_COLUMNS, SilverSchemaError


class SchemaRepairSandboxTests(unittest.TestCase):
    def record(self, columns: list[str]) -> dict:
        evidence = SilverSchemaError(columns, ["amount"]).diagnostic_evidence
        return {
            "dag_id": "datarescue_daily_close", "run_id": "failed-run", "task_id": "silver_clean",
            "status": "failed", "validation_scenario": "missing_amount", "error": {"evidence": evidence},
        }

    def test_requires_confirmed_failure_from_isolated_run(self):
        columns = ["amount_renamed" if column == "amount" else column for column in SILVER_COLUMNS]
        record = self.record(columns)
        with TemporaryDirectory() as directory:
            incidents = Path(directory)
            write_run_record(record, incidents)
            self.assertEqual(repair_evidence(incidents, "failed-run", True)["missing_columns"], ["amount"])
            with self.assertRaisesRegex(ValueError, "confirme"):
                repair_evidence(incidents, "failed-run", False)

            write_run_record(record | {"validation_scenario": None}, incidents)
            with self.assertRaisesRegex(ValueError, "scénario isolé"):
                repair_evidence(incidents, "failed-run", True)

    def test_rejects_ambiguous_source_column(self):
        columns = [column for column in SILVER_COLUMNS if column != "amount"]
        with TemporaryDirectory() as directory:
            incidents = Path(directory)
            write_run_record(self.record(columns + ["amount_renamed", "AMOUNT_RENAMED"]), incidents)
            with self.assertRaisesRegex(ValueError, "ambiguïté"):
                repair_evidence(incidents, "failed-run", True)
