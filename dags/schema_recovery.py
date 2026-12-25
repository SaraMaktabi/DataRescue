"""Rejoue les tâches Silver et leurs dépendances avec une approbation Prevyn."""

from datetime import datetime, timezone

from airflow import DAG
from airflow.models.param import Param
from airflow.operators.python import PythonOperator

from src.pipeline.closing_tasks import (
    gold_daily_account_summary,
    gold_daily_merchant_summary,
    gold_reconciliation_check,
    lineage_update,
    notify_completion,
    quality_check_transactions,
    report_export,
)
from src.collector.airflow_events import INCIDENTS_DIR, collect_failure, collect_success
from src.pipeline.recovery import APPROVALS_DB, COMPLETION_TASK, PREPARE_TASK, RECOVERY_DAG_ID, require_recovery_approval
from src.pipeline.silver.sandbox import ORIGINAL_COLUMN, apply_repair, repair_source
from src.pipeline.validation import (
    DOUBLE_ENTRY_CASES, RECOVERY_SCENARIO, pipeline_delta, rejected_table, transaction_table,
)
from src.rules.reconciliation import RECOVERY_GATE_TASK, RECONCILIATION_TASK, check_recovery_allowed, require_balanced


def prepare_recovery(**context) -> dict:
    from delta.tables import DeltaTable

    from src.pipeline.gold.aggregate import (
        build_daily_account_summary, build_reconciliation_check, summarize_reconciliation,
    )
    from src.pipeline.silver.transform import clean_transactions, rejected_transactions
    from src.pipeline.spark_session import get_spark

    approval = require_recovery_approval(APPROVALS_DB, INCIDENTS_DIR, context["run_id"])
    evidence = approval.sandbox
    source = str(repair_source(evidence.source_run_id, evidence.source_scenario))
    backup = str(pipeline_delta(context, "backup", "bronze", "transactions"))
    spark = get_spark("DAG-Recovery-Prepare")
    try:
        source_version = DeltaTable.forPath(spark, source).history(1).select("version").first()[0]
        if source_version != evidence.bronze_version:
            raise ValueError("La table Bronze a changé depuis le bac à sable. Il faut valider le nouvel état.")
        bronze = spark.read.format("delta").option("versionAsOf", source_version).load(source).cache()
        if bronze.count() != evidence.input_rows:
            raise ValueError("Les données Bronze diffèrent de celles validées en bac à sable.")
        repaired = apply_repair(bronze, evidence.repair_kind, evidence.source_column)
        if evidence.repair_kind == "deduplicate" and repaired.count() != evidence.input_rows - evidence.removed_rows:
            raise ValueError("Le nombre de copies exactes diffère du correctif approuvé.")
        candidate = clean_transactions(repaired).cache()
        if candidate.count() != evidence.validated_rows:
            raise ValueError("Le nettoyage ne reproduit pas le résultat validé en bac à sable.")

        reconciliation = build_reconciliation_check(
            repaired, rejected_transactions(repaired), build_daily_account_summary(candidate),
            double_entry=evidence.source_scenario in DOUBLE_ENTRY_CASES,
        ).cache()
        require_balanced(summarize_reconciliation(reconciliation))

        bronze.write.format("delta").mode("overwrite").save(backup)
        backup_version = DeltaTable.forPath(spark, backup).history(1).select("version").first()[0]
        if spark.read.format("delta").option("versionAsOf", backup_version).load(backup).count() != evidence.input_rows:
            raise ValueError("La sauvegarde Bronze est incomplète.")
        return {"backup_version": backup_version, "validated_rows": evidence.validated_rows,
                "source_column": evidence.source_column, "repair_kind": evidence.repair_kind,
                "source_scenario": evidence.source_scenario}
    finally:
        spark.stop()


def restart_silver(**context) -> dict:
    from src.pipeline.silver.transform import save_silver
    from src.pipeline.spark_session import get_spark

    backup = context["ti"].xcom_pull(task_ids=PREPARE_TASK)
    if not backup:
        raise ValueError("La reprise Silver exige la réconciliation R7 et une sauvegarde validée.")

    source = str(pipeline_delta(context, "backup", "bronze", "transactions"))
    destination = transaction_table(context, "silver")
    spark = get_spark("DAG-Recovery-Silver")
    try:
        bronze = spark.read.format("delta").option("versionAsOf", backup["backup_version"]).load(source)
        source_column = backup.get("source_column", ORIGINAL_COLUMN)
        repaired = apply_repair(bronze, backup.get("repair_kind", "rename"), source_column)
        # R7 compare Gold à la source corrigée, conservée avec la reprise.
        corrected = str(transaction_table(context, "bronze"))
        repaired.write.format("delta").mode("overwrite").option("overwriteSchema", "true").save(corrected)
        counts = save_silver(spark.read.format("delta").load(corrected), destination, rejected_table(context))
        if counts["silver_count"] != backup["validated_rows"]:
            raise ValueError("La reprise Silver diffère du résultat validé en bac à sable.")
        return counts
    finally:
        spark.stop()


with DAG(
    dag_id=RECOVERY_DAG_ID,
    description="Reprise R1 après approbation, contrôle R7 et sauvegarde Bronze",
    start_date=datetime(2024, 1, 1, tzinfo=timezone.utc),
    schedule=None,
    catchup=False,
    max_active_runs=1,
    tags=["datarescue", "recovery"],
    params={"validation_scenario": Param(RECOVERY_SCENARIO, const=RECOVERY_SCENARIO)},
    default_args={"retries": 0, "on_failure_callback": collect_failure},
) as dag:
    prepare = PythonOperator(task_id=PREPARE_TASK, python_callable=prepare_recovery, on_success_callback=collect_success)
    silver = PythonOperator(task_id="silver_clean", python_callable=restart_silver, on_success_callback=collect_success)
    quality = PythonOperator(task_id="quality_check_transactions", python_callable=quality_check_transactions)
    accounts = PythonOperator(task_id="gold_daily_account_summary", python_callable=gold_daily_account_summary)
    merchants = PythonOperator(task_id="gold_daily_merchant_summary", python_callable=gold_daily_merchant_summary)
    reconciliation = PythonOperator(task_id=RECONCILIATION_TASK, python_callable=gold_reconciliation_check)
    gate = PythonOperator(task_id=RECOVERY_GATE_TASK, python_callable=check_recovery_allowed)
    lineage = PythonOperator(task_id="lineage_update", python_callable=lineage_update)
    reports = PythonOperator(task_id="report_export", python_callable=report_export)
    notify = PythonOperator(task_id=COMPLETION_TASK, python_callable=notify_completion, on_success_callback=collect_success)

    prepare >> silver >> quality >> [accounts, merchants]
    [accounts, merchants] >> reconciliation >> gate >> [lineage, reports]
    [lineage, reports] >> notify
