"""Valide le renommage R1 sur les données isolées d'un incident Airflow."""

import hashlib
import json
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, Field

from src.collector.airflow_events import run_record_path
from src.pipeline.validation import transaction_table
from src.rules.schema_diagnosis import diagnose_schema

ORIGINAL_COLUMN = "amount_renamed"
EXPECTED_COLUMN = "amount"
SANDBOX_DAG_ID = "datarescue_schema_repair_sandbox"
SANDBOX_TASK_ID = "validate_schema_repair"
SANDBOX_DIR = Path(__file__).resolve().parents[3] / "data" / "scenarios" / "airflow_schema_repair"


class SandboxValidation(BaseModel):
    source_run_id: str
    source_column: Literal["amount_renamed"] = ORIGINAL_COLUMN
    target_column: Literal["amount"] = EXPECTED_COLUMN
    bronze_version: int = Field(ge=0)
    input_rows: int = Field(gt=0)
    validated_rows: int = Field(gt=0)
    duplicates: Literal[0]
    critical_nulls: Literal[0]


def repair_evidence(incidents: Path, source_run_id: str, confirm_mapping: bool) -> dict:
    if not source_run_id.strip() or confirm_mapping is not True:
        raise ValueError("Indique le run Silver en échec et confirme le renommage dans le bac à sable.")

    dag_id, task_id = "datarescue_daily_close", "silver_clean"
    record_path = run_record_path(incidents, dag_id, source_run_id, task_id)
    try:
        record = json.loads(record_path.read_bytes())
    except (OSError, ValueError) as exc:
        raise ValueError("Dossier d'incident Silver introuvable ou illisible.") from exc

    expected = {
        "dag_id": dag_id, "run_id": source_run_id, "task_id": task_id,
        "status": "failed", "validation_scenario": "missing_amount",
    }
    if not isinstance(record, dict) or any(record.get(key) != value for key, value in expected.items()):
        raise ValueError("Sélectionne un incident Silver du scénario isolé missing_amount.")

    error = record.get("error")
    diagnosis = diagnose_schema(error.get("evidence")) if isinstance(error, dict) else None
    if not diagnosis or diagnosis["missing_columns"] != [EXPECTED_COLUMN]:
        raise ValueError("Le diagnostic R1 doit identifier uniquement la colonne amount comme manquante.")
    columns = diagnosis["observed_columns"]
    normalized = [column.lower() for column in columns]
    if (ORIGINAL_COLUMN not in columns or normalized.count(ORIGINAL_COLUMN) != 1
            or EXPECTED_COLUMN in normalized):
        raise ValueError("Le renommage amount_renamed vers amount doit être sans ambiguïté.")
    return diagnosis


def repair_source(source_run_id: str) -> Path:
    context = {"run_id": source_run_id, "params": {"validation_scenario": "missing_amount"}}
    return transaction_table(context, "bronze")


def validate_schema_repair(source_run_id: str, sandbox_run_id: str, diagnosis: dict) -> SandboxValidation:
    from delta.tables import DeltaTable
    from pyspark.sql import functions as F

    from src.pipeline.silver.transform import check_transaction_quality, clean_transactions
    from src.pipeline.spark_session import get_spark

    source = repair_source(source_run_id)
    destination = SANDBOX_DIR / hashlib.sha256(sandbox_run_id.encode("utf-8")).hexdigest() / "silver"
    if not source.is_dir():
        raise ValueError("Table Bronze isolée introuvable pour ce run.")

    spark = get_spark("DAG-Sandbox-R1")
    try:
        version = DeltaTable.forPath(spark, str(source)).history(1).select("version").first()[0]
        bronze = spark.read.format("delta").option("versionAsOf", version).load(str(source))
        if bronze.columns != diagnosis["observed_columns"]:
            raise ValueError("Le schéma Bronze a changé depuis le diagnostic R1.")

        input_rows, invalid_amounts = bronze.agg(
            F.count("*"),
            F.count(F.when(F.col(ORIGINAL_COLUMN).isNotNull()
                           & F.expr("try_cast(amount_renamed as double)").isNull(), 1)),
        ).first()
        if invalid_amounts:
            raise ValueError(f"{invalid_amounts} montants ne peuvent pas être convertis au format Silver.")

        silver = clean_transactions(bronze.withColumnRenamed(ORIGINAL_COLUMN, EXPECTED_COLUMN)).cache()
        quality = check_transaction_quality(silver)
        if not quality["total"]:
            raise ValueError("Le correctif n'a produit aucune ligne Silver valide.")

        silver.write.format("delta").mode("overwrite").save(str(destination))
        return SandboxValidation(
            source_run_id=source_run_id, bronze_version=version, input_rows=input_rows,
            validated_rows=quality["total"], duplicates=quality["duplicates"], critical_nulls=quality["nulls"],
        )
    finally:
        spark.stop()
