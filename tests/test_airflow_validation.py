import csv
import unittest
from collections import defaultdict
from decimal import Decimal
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from src.pipeline.validation import pipeline_delta, prepare_source, report_directory, transaction_table, validation_case
from src.pipeline.silver.schema import SILVER_COLUMNS


class AirflowValidationTests(unittest.TestCase):
    def test_validation_uses_a_separate_csv_and_delta_directory_per_run(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "original.csv"
            source.write_text("transaction_id,amount\n1,15.00\n", encoding="utf-8")
            baseline = source.read_bytes()
            normal = {"run_id": "manual__normal", "params": {"validation_scenario": "nominal"}}
            failure = {"run_id": "manual__schema", "params": {"validation_scenario": "missing_amount"}}
            with (
                patch("src.pipeline.validation.VALIDATION_DIR", root / "validation"),
                patch("src.pipeline.validation.data_raw", return_value=source),
            ):
                self.assertEqual(prepare_source({}), source)
                nominal_csv = prepare_source(normal)
                broken_csv = prepare_source(failure)
                self.assertNotEqual(nominal_csv.parent, broken_csv.parent)
                for path, expected in [(nominal_csv, "amount"), (broken_csv, "amount_renamed")]:
                    with path.open(encoding="utf-8", newline="") as stream:
                        self.assertEqual(list(csv.reader(stream)), [["transaction_id", expected], ["1", "15.00"]])
                self.assertEqual(transaction_table(normal, "silver"),
                                 nominal_csv.parent / "delta" / "silver" / "transactions")
                self.assertEqual(source.read_bytes(), baseline)

    def test_full_gold_keeps_reports_and_lineage_inside_validation_run(self):
        context = {"run_id": "manual__gold", "params": {"validation_scenario": "full_gold"}}
        with patch("src.pipeline.validation.VALIDATION_DIR", Path("isolated")):
            directory = report_directory(context).parent
            self.assertEqual(report_directory(context), directory / "reports")
            self.assertEqual(pipeline_delta(context, "gold", "reconciliation_check"),
                             directory / "delta" / "gold" / "reconciliation_check")
            self.assertEqual(pipeline_delta(context, "lineage", "graph.json"),
                             directory / "delta" / "lineage" / "graph.json")
        with patch("src.pipeline.validation.data_reports", return_value=Path("regular-reports")):
            self.assertEqual(report_directory({}), Path("regular-reports"))

    def test_unknown_scenario_does_not_fall_back_to_regular_data(self):
        with self.assertRaises(ValueError):
            validation_case({"params": {"validation_scenario": "typo"}})

    def test_reconciliation_scenarios_differ_by_one_credit(self):
        rows_by_case = {}
        with (
            TemporaryDirectory() as directory,
            patch("src.pipeline.validation.VALIDATION_DIR", Path(directory)),
            patch("src.pipeline.validation.data_raw", side_effect=AssertionError("Source de test indépendante")),
        ):
            for case in ("gold_balanced", "gold_mismatch"):
                context = {"run_id": f"manual__{case}", "params": {"validation_scenario": case}}
                with prepare_source(context).open(encoding="utf-8", newline="") as stream:
                    reader = csv.DictReader(stream)
                    self.assertEqual(reader.fieldnames, [*SILVER_COLUMNS, "merchant_city", "merchant_state"])
                    rows_by_case[case] = list(reader)

        balanced = rows_by_case["gold_balanced"]
        mismatch = rows_by_case["gold_mismatch"]
        self.assertEqual(mismatch, balanced[:-1])
        for rows, expected in ((balanced, Decimal("0.00")), (mismatch, Decimal("-25.00"))):
            totals = defaultdict(Decimal)
            for row in rows:
                totals[row["timestamp"][:10]] += Decimal(row["amount"])
            self.assertEqual(totals, {"2026-11-29": Decimal("0.00"), "2026-11-30": expected})
