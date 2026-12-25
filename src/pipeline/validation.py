"""Prépare les données isolées d'une validation manuelle du DAG de clôture."""

import csv
import hashlib
from itertools import islice
from pathlib import Path

from src.pipeline.paths import data_delta, data_raw, data_reports
from src.rules.source import check_source

RECONCILIATION_CASES = ("gold_balanced", "gold_mismatch")
MEMORY_CASES = ("memory_pressure", "memory_safe")
IMPORTED_SCENARIO = "imported_csv"
GOLD_VALIDATION_CASES = ("full_gold", *RECONCILIATION_CASES, *MEMORY_CASES, IMPORTED_SCENARIO)
VALIDATION_CASES = ("nominal", "missing_amount", *GOLD_VALIDATION_CASES)
RECONCILIATION_COLUMNS = (
    "transaction_id", "account_id", "card_id", "amount", "timestamp", "merchant_id", "mcc",
    "merchant_city", "merchant_state",
)
RECONCILIATION_ROWS = (
    (1, 101, 201, "-50.00", "2026-11-29 10:00:00", 301, 5411, "Boston", "MA"),
    (2, 102, 202, "50.00", "2026-11-29 10:00:00", 301, 5411, "Boston", "MA"),
    (3, 101, 201, "-25.00", "2026-11-30 10:00:00", 301, 5411, "Boston", "MA"),
    (4, 102, 202, "25.00", "2026-11-30 10:00:00", 301, 5411, "Boston", "MA"),
)
# Fichiers d'écritures en partie double : débits et crédits doivent s'équilibrer chaque jour.
# Les paiements par carte de la source habituelle n'ont pas cette propriété.
DOUBLE_ENTRY_CASES = (*RECONCILIATION_CASES, *MEMORY_CASES, IMPORTED_SCENARIO)
VALIDATION_ROWS = 1000
VALIDATION_DIR = Path(__file__).resolve().parents[2] / "data" / "scenarios" / "airflow_validation"
RECOVERY_SCENARIO = "schema_recovery"
RECOVERY_DIR = VALIDATION_DIR.with_name("airflow_recovery")


def validation_case(context: dict) -> str | None:
    value = context.get("params", {}).get("validation_scenario", "off")
    if value not in ("off", *VALIDATION_CASES, RECOVERY_SCENARIO):
        raise ValueError("Scénario de validation Airflow inconnu.")
    return None if value == "off" else value


def validation_root(context: dict) -> Path | None:
    case = validation_case(context)
    if not case:
        return None
    run_id = context["run_id"]
    directory = RECOVERY_DIR if case == RECOVERY_SCENARIO else VALIDATION_DIR
    return directory / hashlib.sha256(run_id.encode("utf-8")).hexdigest()


def transaction_source(context: dict) -> Path:
    directory = validation_root(context)
    return directory / "transactions.csv" if directory else data_raw("transactions.csv")


def transaction_table(context: dict, layer: str) -> Path:
    return pipeline_delta(context, layer, "transactions")


def rejected_table(context: dict) -> Path:
    return pipeline_delta(context, "silver", "rejected_transactions")


def pipeline_delta(context: dict, *parts: str) -> Path:
    directory = validation_root(context)
    return directory / "delta" / Path(*parts) if directory else data_delta(*parts)


def report_directory(context: dict) -> Path:
    directory = validation_root(context)
    return directory / "reports" if directory else data_reports()


def prepare_source(context: dict) -> Path:
    target = transaction_source(context)
    scenario = validation_case(context)
    if not scenario or scenario == IMPORTED_SCENARIO:
        return target

    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_suffix(".tmp")
    try:
        with temporary.open("w", encoding="utf-8", newline="") as copy:
            writer = csv.writer(copy)
            if scenario in (*RECONCILIATION_CASES, *MEMORY_CASES):
                rows = RECONCILIATION_ROWS[:-1] if scenario == "gold_mismatch" else RECONCILIATION_ROWS
                writer.writerow(RECONCILIATION_COLUMNS)
                writer.writerows(rows)
            else:
                source = data_raw("transactions.csv")
                check_source(source)
                with source.open(encoding="utf-8-sig", newline="") as original:
                    reader = csv.reader(original)
                    columns = next(reader, [])
                    if "amount" not in columns or "amount_renamed" in columns:
                        raise ValueError("L'en-tête source ne permet pas de tester le renommage de amount.")
                    if scenario == "missing_amount":
                        columns[columns.index("amount")] = "amount_renamed"
                    writer.writerow(columns)
                    writer.writerows(islice(reader, VALIDATION_ROWS))
        temporary.replace(target)
    finally:
        temporary.unlink(missing_ok=True)
    return target
