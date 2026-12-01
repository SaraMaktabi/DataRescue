"""
DAG de clôture journalière DataRescue.

10 tâches métier, une tâche de prédiction et deux contrôles de poursuite :
  1. extract_transactions          (capteur source)
  2. bronze_ingest                 (ingestion brute)
     predict_silver_failure       (score en mode observation)
  3. silver_clean                  (nettoyage)
  4. quality_check_transactions    (contrôles qualité)
  5. gold_daily_account_summary    (agrégats comptes)
  6. gold_daily_merchant_summary   (agrégats marchands)
  7. gold_reconciliation_check     (réconciliation débits/crédits)
  8. lineage_update                (graphe NetworkX)
  9. report_export                 (export reporting)
     check_recovery_allowed       (escalade R7 si écart)
 10. notify_completion             (clôture + audit)

Exécution manuelle uniquement (schedule=None) pour le PFA.
"""
from __future__ import annotations

import datetime as dt
import sys
from pathlib import Path

from airflow import DAG
from airflow.models.param import Param
from airflow.operators.python import PythonOperator, ShortCircuitOperator

# Ajoute /opt/airflow au chemin pour que Python trouve le package 'src'
project_root = Path(__file__).parent.parent  # remonte de dags/ vers /opt/airflow
if str(project_root) not in sys.path:
    sys.path.insert(0, str(project_root))

from src.collector.airflow_events import collect_failure, collect_success
from src.pipeline.silver.schema import SILVER_COLUMNS, validate_silver_schema
from src.pipeline.validation import (
    VALIDATION_CASES, pipeline_delta, prepare_source, report_directory,
    transaction_source, transaction_table, validation_case,
)
from src.prediction.airflow_score import predict_silver
from src.rules.reconciliation import RECOVERY_GATE_TASK, RECONCILIATION_TASK, check_recovery_allowed
from src.utils.logging import get_logger

log = get_logger("dag_daily_close")


# ---------------------------------------------------------------------------
# Tâches
# ---------------------------------------------------------------------------

def extract_transactions(**context) -> dict:
    """Vérifie que le fichier source est présent et lisible."""
    import pandas as pd

    path = prepare_source(context)
    if not path.exists():
        raise FileNotFoundError(f"Fichier source introuvable : {path}")

    df = pd.read_csv(path, nrows=1)
    log.info("Source OK : %s | colonnes=%s", path, list(df.columns))
    return {"source": str(path), "columns": list(df.columns)}


def bronze_ingest(**context) -> dict:
    """Ingestion brute CSV -> Delta bronze."""
    from pyspark.sql import functions as F
    from src.pipeline.spark_session import get_spark

    source = transaction_source(context)
    file_size_mb = source.stat().st_size / 1_000_000
    spark = get_spark("DAG-Bronze")
    df = (
        spark.read
        .option("header", "true")
        .option("inferSchema", "true")
        .csv(str(source))
    )
    stats = df.agg(
        F.count("*").alias("rows"),
        *(F.count(F.col("`" + column.replace("`", "``") + "`")).alias(f"nonnull_{i}")
          for i, column in enumerate(df.columns)),
    ).first()
    count = stats[0]
    total_cells = count * len(df.columns)
    null_rate = 100 * (total_cells - sum(stats[1:])) / total_cells if total_cells else None
    (
        df.write
        .format("delta")
        .mode("overwrite")
        .save(str(transaction_table(context, "bronze")))
    )
    log.info("Bronze : %d lignes", count)
    spark.stop()
    return {"bronze_count": count, "file_size_mb": file_size_mb, "input_null_rate_pct": null_rate}


def silver_clean(**context) -> dict:
    """Nettoyage Bronze -> Silver."""
    from pyspark.sql import functions as F
    from src.pipeline.spark_session import get_spark

    spark = get_spark("DAG-Silver")
    try:
        df = spark.read.format("delta").load(str(transaction_table(context, "bronze")))
        case_sensitive = spark.conf.get("spark.sql.caseSensitive") == "true"
        validate_silver_schema(df.columns, case_sensitive=case_sensitive)
        for column, spark_type in SILVER_COLUMNS.items():
            df = df.withColumn(column, F.col(column).cast(spark_type))
        df = df.filter(
            F.col("transaction_id").isNotNull()
            & F.col("amount").isNotNull()
            & F.col("timestamp").isNotNull()
            & (F.abs(F.col("amount")) <= 10_000)
        )
        df = (
            df
            .withColumn("_ingested_at", F.current_timestamp())
            .withColumn("_source", F.lit("transactions.csv"))
        )
        count = df.count()
        (
            df.write
            .format("delta")
            .mode("overwrite")
            .save(str(transaction_table(context, "silver")))
        )
    finally:
        failure_in_progress = sys.exc_info()[0] is not None
        try:
            spark.stop()
        except Exception:
            if not failure_in_progress:
                raise
            log.warning("Impossible d'arrêter Spark après l'échec Silver", exc_info=True)
    log.info("Silver : %d lignes", count)
    return {"silver_count": count}


def quality_check_transactions(**context) -> dict:
    """Contrôles qualité : unicité, nulls, montants."""
    from pyspark.sql import functions as F
    from src.pipeline.spark_session import get_spark

    spark = get_spark("DAG-Quality")
    df = spark.read.format("delta").load(str(transaction_table(context, "silver")))

    total = df.count()

    # Contrôle 1 : unicité de transaction_id
    duplicates = df.groupBy("transaction_id").count().filter(F.col("count") > 1).count()
    if duplicates > 0:
        raise ValueError(f"Doublons détectés : {duplicates} transaction_id dupliqués")

    # Contrôle 2 : nulls sur colonnes critiques
    nulls = df.filter(
        F.col("transaction_id").isNull()
        | F.col("amount").isNull()
        | F.col("timestamp").isNull()
    ).count()
    if nulls > 0:
        raise ValueError(f"Nulls détectés : {nulls} lignes avec nulls critiques")

    log.info("Qualité OK : %d lignes, 0 doublon, 0 null", total)
    spark.stop()
    return {"total": total, "duplicates": duplicates, "nulls": nulls}


def continue_to_gold(**context) -> bool:
    return validation_case(context) in (None, "full_gold")


def gold_daily_account_summary(**context) -> dict:
    """Agrégats par compte et par jour."""
    from src.pipeline.gold.aggregate import build_daily_account_summary
    from src.pipeline.spark_session import get_spark
    from src.utils.logging import get_logger

    log = get_logger("dag_gold_accounts")
    spark = get_spark("DAG-Gold-Accounts")

    silver = spark.read.format("delta").load(str(transaction_table(context, "silver")))
    summary = build_daily_account_summary(silver)
    count = summary.count()

    (
        summary.write
        .format("delta")
        .mode("overwrite")
        .save(str(pipeline_delta(context, "gold", "daily_account_summary")))
    )

    log.info("Gold daily_account_summary : %d lignes", count)
    spark.stop()
    return {"gold_account_summary_count": count}


def gold_daily_merchant_summary(**context) -> dict:
    """Agrégats par marchand et par jour."""
    from src.pipeline.gold.aggregate import build_daily_merchant_summary
    from src.pipeline.spark_session import get_spark
    from src.utils.logging import get_logger

    log = get_logger("dag_gold_merchants")
    spark = get_spark("DAG-Gold-Merchants")

    silver = spark.read.format("delta").load(str(transaction_table(context, "silver")))
    merchant = build_daily_merchant_summary(silver)
    count = merchant.count()

    (
        merchant.write
        .format("delta")
        .mode("overwrite")
        .save(str(pipeline_delta(context, "gold", "daily_merchant_summary")))
    )

    log.info("Gold daily_merchant_summary : %d lignes", count)
    spark.stop()
    return {"gold_merchant_summary_count": count}


def gold_reconciliation_check(**context) -> dict:
    """Contrôle débits = crédits par jour (règle R7)."""
    from src.pipeline.gold.aggregate import build_reconciliation_check
    from src.pipeline.spark_session import get_spark
    from src.utils.logging import get_logger
    from pyspark.sql import functions as F

    log = get_logger("dag_gold_recon")
    spark = get_spark("DAG-Gold-Recon")

    try:
        silver = spark.read.format("delta").load(str(transaction_table(context, "silver")))
        recon = build_reconciliation_check(silver).cache()
        count = recon.count()
        mismatches = recon.filter(~F.coalesce(F.col("is_reconciled"), F.lit(False)))
        non_reconciled = mismatches.count()
        examples = [
            {**row.asDict(), "date": row.date.isoformat()}
            for row in mismatches.orderBy("date")
            .select("date", "total_debits", "total_credits", "difference").limit(10).collect()
        ] if non_reconciled else []
        (
            recon.write
            .format("delta")
            .mode("overwrite")
            .save(str(pipeline_delta(context, "gold", "reconciliation_check")))
        )
    finally:
        spark.stop()

    log.info("Gold reconciliation_check : %d jours, %d non réconciliés", count, non_reconciled)
    return {"days": count, "non_reconciled": non_reconciled, "examples": examples}


def lineage_update(**context) -> dict:
    """Met à jour le graphe de lignage NetworkX."""
    from src.lineage.graph import build_lineage_graph, save_graph
    from src.utils.logging import get_logger

    log = get_logger("dag_lineage")
    g = build_lineage_graph()
    save_graph(g, path=pipeline_delta(context, "lineage", "graph.json"))
    log.info("Lignage mis à jour : %d nœuds, %d arêtes", g.number_of_nodes(), g.number_of_edges())
    return {"nodes": g.number_of_nodes(), "edges": g.number_of_edges()}


def report_export(**context) -> dict:
    """Export des tables Gold en CSV pour le reporting."""
    from src.pipeline.gold.export import export_reports

    reports = export_reports(pipeline_delta(context, "gold"), report_directory(context))
    return {"status": "exported", "reports": reports}


def notify_completion(**context) -> dict:
    """Clôture : log d'audit final."""
    run_date = context.get("ds", "unknown")
    log.info("Pipeline clôturé pour %s", run_date)
    return {"status": "completed", "date": run_date}


# ---------------------------------------------------------------------------
# DAG
# ---------------------------------------------------------------------------

with DAG(
    dag_id="datarescue_daily_close",
    description="Clôture journalière bancaire : Bronze -> Silver -> Gold -> Reporting",
    start_date=dt.datetime(2024, 1, 1),
    schedule=None,  # exécution manuelle uniquement (PFA)
    catchup=False,
    tags=["datarescue", "banking", "medallion"],
    params={
        "validation_scenario": Param(
            "off", type="string", enum=["off", *VALIDATION_CASES],
            title="Scénario de validation isolée",
            description="off pour la clôture habituelle, nominal et missing_amount pour les tests Silver, full_gold pour valider jusqu’aux rapports.",
        ),
    },
    default_args={
        "owner": "datarescue",
        "retries": 1,
        "retry_delay": dt.timedelta(minutes=2),
    },
) as dag:

    t1_extract = PythonOperator(task_id="extract_transactions", python_callable=extract_transactions)
    t2_bronze = PythonOperator(task_id="bronze_ingest", python_callable=bronze_ingest)
    silver_score = PythonOperator(
        task_id="predict_silver_failure",
        python_callable=predict_silver,
        do_xcom_push=False,
    )
    t3_silver = PythonOperator(
        task_id="silver_clean",
        python_callable=silver_clean,
        on_success_callback=collect_success,
        on_failure_callback=collect_failure,
    )
    t4_quality = PythonOperator(task_id="quality_check_transactions", python_callable=quality_check_transactions)
    validation_gate = ShortCircuitOperator(
        task_id="continue_to_gold", python_callable=continue_to_gold, do_xcom_push=False,
    )

    t5_gold_accounts = PythonOperator(task_id="gold_daily_account_summary", python_callable=gold_daily_account_summary)
    t6_gold_merchants = PythonOperator(task_id="gold_daily_merchant_summary", python_callable=gold_daily_merchant_summary)

    t7_reconciliation = PythonOperator(task_id=RECONCILIATION_TASK, python_callable=gold_reconciliation_check)

    t8_lineage = PythonOperator(task_id="lineage_update", python_callable=lineage_update)
    t9_report = PythonOperator(task_id="report_export", python_callable=report_export)
    recovery_gate = PythonOperator(
        task_id=RECOVERY_GATE_TASK,
        python_callable=check_recovery_allowed,
        retries=0,
        on_success_callback=collect_success,
        on_failure_callback=collect_failure,
    )
    t10_notify = PythonOperator(task_id="notify_completion", python_callable=notify_completion)

    # Dépendances
    t1_extract >> t2_bronze >> silver_score >> t3_silver >> t4_quality
    t4_quality >> validation_gate >> [t5_gold_accounts, t6_gold_merchants]
    [t5_gold_accounts, t6_gold_merchants] >> t7_reconciliation
    t7_reconciliation >> [t8_lineage, t9_report]
    [t8_lineage, t9_report] >> recovery_gate >> t10_notify
