import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from src.collector.airflow_events import write_run_record
from src.pipeline.silver.sandbox import amount_candidates, repair_evidence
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

    def test_import_requires_an_explicit_observed_amount_column(self):
        columns = [column for column in SILVER_COLUMNS if column != "amount"]
        columns += ["transaction_amount", "montant", "merchant_city", "merchant_state"]
        with TemporaryDirectory() as directory:
            incidents = Path(directory)
            record = self.record(columns) | {"validation_scenario": "imported_csv"}
            write_run_record(record, incidents)
            for invalid in (None, "merchant_city", "missing_source"):
                with self.assertRaisesRegex(ValueError, "ambiguïté"):
                    repair_evidence(incidents, "failed-run", True, invalid)
            diagnosis = repair_evidence(incidents, "failed-run", True, "transaction_amount")
            self.assertEqual(diagnosis["source_column"], "transaction_amount")
            self.assertEqual(amount_candidates(diagnosis, "imported_csv"), ["transaction_amount", "montant"])
