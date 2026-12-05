"""Valide le renommage R1 sur les données isolées d'un incident Airflow."""

import hashlib
import json
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, Field

from src.collector.airflow_events import run_record_path
from src.pipeline.imported_transactions import MERCHANT_COLUMNS
from src.pipeline.silver.schema import SILVER_COLUMNS
from src.pipeline.validation import IMPORTED_SCENARIO, transaction_table
from src.rules.schema_diagnosis import diagnose_schema
from src.rules.duplicates import diagnose_duplicates

ORIGINAL_COLUMN = "amount_renamed"
EXPECTED_COLUMN = "amount"
AMOUNT_ALIASES = {"amount_renamed", "transaction_amount", "txn_amount", "montant", "montant_transaction"}
SANDBOX_DAG_ID = "datarescue_schema_repair_sandbox"
SANDBOX_TASK_ID = "validate_schema_repair"
SANDBOX_DIR = Path(__file__).resolve().parents[3] / "data" / "scenarios" / "airflow_schema_repair"


class SandboxValidation(BaseModel):
    source_run_id: str
    source_column: str | None = Field(default=ORIGINAL_COLUMN, min_length=1, max_length=128)
    target_column: Literal["amount"] | None = EXPECTED_COLUMN
    source_scenario: Literal["missing_amount", "imported_csv"] = "missing_amount"
    bronze_version: int = Field(ge=0)
    input_rows: int = Field(gt=0)
    validated_rows: int = Field(gt=0)
    duplicates: Literal[0]
    critical_nulls: Literal[0]
    repair_kind: Literal["rename", "deduplicate"] = "rename"
    removed_rows: int = Field(default=0, ge=0)


def amount_candidates(diagnosis: dict, scenario: str | None) -> list[str]:
    if diagnosis["missing_columns"] != [EXPECTED_COLUMN]:
        return []
    columns = diagnosis["observed_columns"]
    normalized = [column.lower() for column in columns]
    if EXPECTED_COLUMN in normalized:
        return []
    if scenario == "missing_amount":
        return [ORIGINAL_COLUMN] if ORIGINAL_COLUMN in columns and normalized.count(ORIGINAL_COLUMN) == 1 else []
    if scenario != IMPORTED_SCENARIO:
        return []
    return [
        column for column in columns
        if normalized.count(column.lower()) == 1
        and column.lower() not in (SILVER_COLUMNS.keys() | MERCHANT_COLUMNS)
    ]


def incident_record(incidents: Path, source_run_id: str) -> dict:
    dag_id, task_id = "datarescue_daily_close", "silver_clean"
    record_path = run_record_path(incidents, dag_id, source_run_id, task_id)
    try:
        record = json.loads(record_path.read_bytes())
    except (OSError, ValueError) as exc:
        raise ValueError("Dossier d'incident Silver introuvable ou illisible.") from exc

    expected = {
        "dag_id": dag_id, "run_id": source_run_id, "task_id": task_id,
        "status": "failed",
    }
    if not isinstance(record, dict) or any(record.get(key) != value for key, value in expected.items()):
        raise ValueError("Sélectionne un incident Silver du DAG de clôture.")

    scenario = record.get("validation_scenario")
    if scenario not in ("missing_amount", IMPORTED_SCENARIO):
        raise ValueError("Sélectionne un incident Silver d’un scénario isolé ou d’un CSV importé.")
    return record


def schema_repair_diagnosis(incidents: Path, source_run_id: str) -> dict:
    record = incident_record(incidents, source_run_id)
    error = record.get("error")
    diagnosis = diagnose_schema(error.get("evidence")) if isinstance(error, dict) else None
    if not diagnosis or diagnosis["missing_columns"] != [EXPECTED_COLUMN]:
        raise ValueError("Le diagnostic R1 doit identifier uniquement la colonne amount comme manquante.")
    return {**diagnosis, "source_scenario": record["validation_scenario"]}


def duplicate_repair_diagnosis(incidents: Path, source_run_id: str) -> dict:
    record = incident_record(incidents, source_run_id)
    error = record.get("error")
    diagnosis = diagnose_duplicates(error.get("evidence")) if isinstance(error, dict) else None
    if not diagnosis or record["validation_scenario"] != IMPORTED_SCENARIO:
        raise ValueError("La déduplication exige un incident de doublons dans un CSV importé.")
    return diagnosis


def repair_plan(incidents: Path, source_run_id: str, confirmed: bool,
                source_column: str | None, repair_kind: str) -> dict:
    if repair_kind == "rename":
        return repair_evidence(incidents, source_run_id, confirmed, source_column)
    diagnosis = duplicate_repair_diagnosis(incidents, source_run_id)
    if confirmed is not True or diagnosis["conflicting_ids"] or source_column is not None:
        raise ValueError("La déduplication exige une confirmation et aucun identifiant conflictuel.")
    return {**diagnosis, "repair_kind": "deduplicate", "source_column": None,
            "source_scenario": IMPORTED_SCENARIO}


def apply_repair(bronze, repair_kind: str, source_column: str | None):
    from src.pipeline.silver.transform import remove_exact_duplicates

    if repair_kind == "deduplicate":
        return remove_exact_duplicates(bronze)
    if source_column not in bronze.columns or EXPECTED_COLUMN in bronze.columns:
        raise ValueError("Le schéma Bronze ne permet plus le renommage approuvé.")
    return bronze.withColumnRenamed(source_column, EXPECTED_COLUMN)


def repair_evidence(incidents: Path, source_run_id: str, confirm_mapping: bool,
                    source_column: str | None = None) -> dict:
    if not source_run_id.strip() or confirm_mapping is not True:
        raise ValueError("Indique le run Silver en échec et confirme le renommage dans le bac à sable.")
    diagnosis = schema_repair_diagnosis(incidents, source_run_id)
    scenario = diagnosis["source_scenario"]
    candidates = amount_candidates(diagnosis, scenario)
    if source_column is None and scenario == "missing_amount":
        source_column = ORIGINAL_COLUMN
    if source_column not in candidates:
        raise ValueError("Choisis sans ambiguïté une colonne observée à renommer en amount.")
    return {**diagnosis, "source_column": source_column}


def repair_source(source_run_id: str, scenario: str = "missing_amount") -> Path:
    context = {"run_id": source_run_id, "params": {"validation_scenario": scenario}}
    return transaction_table(context, "bronze")


def validate_schema_repair(source_run_id: str, sandbox_run_id: str, diagnosis: dict) -> SandboxValidation:
    from delta.tables import DeltaTable
    from pyspark.sql import functions as F

    from src.pipeline.silver.transform import check_transaction_quality, clean_transactions
    from src.pipeline.spark_session import get_spark

    scenario, source_column = diagnosis["source_scenario"], diagnosis["source_column"]
    kind = diagnosis.get("repair_kind", "rename")
    source = repair_source(source_run_id, scenario)
    destination = SANDBOX_DIR / hashlib.sha256(sandbox_run_id.encode("utf-8")).hexdigest() / "silver"
    if not source.is_dir():
        raise ValueError("Table Bronze isolée introuvable pour ce run.")

    spark = get_spark("DAG-Sandbox-R1")
    try:
        version = DeltaTable.forPath(spark, str(source)).history(1).select("version").first()[0]
        bronze = spark.read.format("delta").option("versionAsOf", version).load(str(source))
        if kind == "rename" and bronze.columns != diagnosis["observed_columns"]:
            raise ValueError("Le schéma Bronze a changé depuis le diagnostic R1.")

        candidate = apply_repair(bronze, kind, source_column).cache()
        identifier = "`" + EXPECTED_COLUMN + "`"
        parsed = F.expr(f"try_cast({identifier} as double)")
        invalid = F.col(identifier).isNotNull() & parsed.isNull()
        if scenario == IMPORTED_SCENARIO:
            invalid = parsed.isNull() | F.isnan(parsed) | (F.abs(parsed) == float("inf"))
        candidate_rows, invalid_amounts = candidate.agg(
            F.count("*"),
            F.count(F.when(invalid, 1)),
        ).first()
        if invalid_amounts:
            raise ValueError(f"{invalid_amounts} montants ne peuvent pas être convertis au format Silver.")

        input_rows = bronze.count() if kind == "deduplicate" else candidate_rows
        if kind == "deduplicate" and candidate_rows >= input_rows:
            raise ValueError("Aucune copie exacte à retirer dans la version Bronze courante.")
        silver = clean_transactions(candidate).cache()
        quality = check_transaction_quality(silver)
        if not quality["total"]:
            raise ValueError("Le correctif n'a produit aucune ligne Silver valide.")
        if scenario == IMPORTED_SCENARIO and quality["total"] != candidate_rows:
            raise ValueError("Le passage en Silver ferait perdre des transactions du fichier importé.")

        silver.write.format("delta").mode("overwrite").save(str(destination))
        return SandboxValidation(
            source_run_id=source_run_id, source_column=source_column, source_scenario=scenario,
            target_column=EXPECTED_COLUMN if kind == "rename" else None,
            repair_kind=kind, removed_rows=input_rows - candidate_rows,
            bronze_version=version, input_rows=input_rows,
            validated_rows=quality["total"], duplicates=quality["duplicates"], critical_nulls=quality["nulls"],
        )
    finally:
        spark.stop()
