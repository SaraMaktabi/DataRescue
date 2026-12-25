import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from fastapi import HTTPException

from src.api import dashboard
from src.api.airflow_recovery import AirflowUnavailable
from src.api.auth import User, record_launch
from src.collector.airflow_events import write_run_record
from src.pipeline.recovery import approve_recovery, list_recovery_approvals, require_recovery_approval
from src.pipeline.silver.sandbox import SANDBOX_DAG_ID, SANDBOX_TASK_ID
from src.pipeline.silver.schema import SILVER_COLUMNS, SilverSchemaError

OPERATOR = User(username="sara", name="Sara", role="operator")
MANAGER = User(username="malak", name="Malak", role="manager")
OTHER_MANAGER = User(username="badr", name="Badr", role="manager")


class AirflowRecoveryTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.incidents = self.root / "data" / "incidents"
        self.database = self.root / "approvals.sqlite"
        self.confirmation = dashboard.RecoveryConfirmation(
            sandbox_run_id="sandbox-1", confirmed=True,
        )
        columns = ["amount_renamed" if column == "amount" else column for column in SILVER_COLUMNS]
        write_run_record({
            "dag_id": "datarescue_daily_close", "run_id": "failed-run", "task_id": "silver_clean",
            "status": "failed", "validation_scenario": "missing_amount",
            "error": {"evidence": SilverSchemaError(columns, ["amount"]).diagnostic_evidence},
        }, self.incidents)
        self.sandbox = {
            "dag_id": SANDBOX_DAG_ID, "run_id": "sandbox-1", "task_id": SANDBOX_TASK_ID,
            "status": "success", "sandbox_validation": {
                "source_run_id": "failed-run", "bronze_version": 0, "input_rows": 10, "validated_rows": 10,
                "duplicates": 0, "critical_nulls": 0,
            },
        }
        write_run_record(self.sandbox, self.incidents)
        record_launch("sandbox-1", "sandbox", OPERATOR)

    def test_dispatch_retry_keeps_original_approval_and_run_id(self):
        with (
            patch.multiple(dashboard, ROOT=self.root, APPROVALS_DB=self.database),
            patch.object(dashboard, "submit_recovery", side_effect=[AirflowUnavailable("Test"), None]) as dispatch,
        ):
            with self.assertRaises(HTTPException) as failure:
                dashboard.create_recovery(self.confirmation, MANAGER)
            self.assertEqual(failure.exception.status_code, 503)
            original, = list_recovery_approvals(self.database).values()
            self.assertIsNone(original.submitted_at)
            self.assertEqual(dashboard.create_recovery(self.confirmation, OTHER_MANAGER), {"run_id": original.run_id})
            self.assertEqual(dashboard.create_recovery(self.confirmation, OTHER_MANAGER), {"run_id": original.run_id})
            self.assertEqual(dispatch.call_count, 2)
            self.assertEqual(dispatch.call_args_list[0], dispatch.call_args_list[1])

        recorded = require_recovery_approval(self.database, self.incidents, original.run_id)
        self.assertEqual(recorded.approved_by, "Malak")
        self.assertIsNotNone(recorded.submitted_at)

    def test_the_person_who_tested_the_fix_cannot_approve_it(self):
        record_launch("sandbox-2", "sandbox", MANAGER)
        for run_id, status in (("sandbox-2", 403), ("lancé-hors-reflow", 409)):
            with patch.multiple(dashboard, ROOT=self.root, APPROVALS_DB=self.database), \
                    self.assertRaises(HTTPException) as failure:
                dashboard.create_recovery(self.confirmation.model_copy(update={"sandbox_run_id": run_id}), MANAGER)
            self.assertEqual(failure.exception.status_code, status)
        self.assertEqual(list_recovery_approvals(self.database), {})

    def test_worker_requires_approval_and_unchanged_sandbox_evidence(self):
        with self.assertRaisesRegex(ValueError, "Approbation humaine introuvable"):
            require_recovery_approval(self.database, self.incidents, "manual")

        with (
            patch.multiple(dashboard, ROOT=self.root, APPROVALS_DB=self.database),
            patch.object(dashboard, "submit_recovery"),
        ):
            run_id = dashboard.create_recovery(self.confirmation, MANAGER)["run_id"]

        evidence = self.sandbox["sandbox_validation"] | {"bronze_version": 1}
        write_run_record(self.sandbox | {"sandbox_validation": evidence}, self.incidents)
        with self.assertRaisesRegex(ValueError, "a changé depuis"):
            require_recovery_approval(self.database, self.incidents, run_id)

    def test_new_validated_bronze_version_has_a_distinct_recovery(self):
        sandbox = dashboard.read_sandbox_validation(self.incidents, "sandbox-1")
        original = approve_recovery(self.database, "sandbox-1", sandbox, "Opératrice")
        revised = approve_recovery(
            self.database, "sandbox-2", sandbox.model_copy(update={"bronze_version": 1}), "Opératrice",
        )
        self.assertNotEqual(original.run_id, revised.run_id)
        self.assertEqual(len(list_recovery_approvals(self.database)), 2)
