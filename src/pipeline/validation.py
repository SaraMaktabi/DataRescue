"""Prépare les données isolées d'une validation manuelle du DAG de clôture."""

import csv
import hashlib
from itertools import islice
from pathlib import Path

from src.pipeline.paths import data_delta, data_raw, data_reports

VALIDATION_CASES = ("nominal", "missing_amount", "full_gold")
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


def pipeline_delta(context: dict, *parts: str) -> Path:
    directory = validation_root(context)
    return directory / "delta" / Path(*parts) if directory else data_delta(*parts)


def report_directory(context: dict) -> Path:
    directory = validation_root(context)
    return directory / "reports" if directory else data_reports()


def prepare_source(context: dict) -> Path:
    target = transaction_source(context)
    scenario = validation_case(context)
    if not scenario:
        return target

    source = data_raw("transactions.csv")
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_suffix(".tmp")
    try:
        with (
            source.open(encoding="utf-8-sig", newline="") as original,
            temporary.open("w", encoding="utf-8", newline="") as copy,
        ):
            reader = csv.reader(original)
            columns = next(reader, [])
            if "amount" not in columns or "amount_renamed" in columns:
                raise ValueError("L'en-tête source ne permet pas de tester le renommage de amount.")
            if scenario == "missing_amount":
                columns[columns.index("amount")] = "amount_renamed"
            writer = csv.writer(copy)
            writer.writerow(columns)
            writer.writerows(islice(reader, VALIDATION_ROWS))
        temporary.replace(target)
    finally:
        temporary.unlink(missing_ok=True)
    return target
