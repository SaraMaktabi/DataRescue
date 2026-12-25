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
  7. gold_reconciliation_check     (aucune perte entre la source et Gold)
     check_recovery_allowed       (escalade R7 si écart)
  8. lineage_update                (graphe NetworkX)
  9. report_export                 (export reporting)
 10. notify_completion             (clôture + audit)

Exécution manuelle uniquement (schedule=None) pour le PFA.
"""
from __future__ import annotations

import datetime as dt
import sys
from time import sleep
from pathlib import Path

from airflow import DAG
from airflow.exceptions import AirflowFailException
from airflow.models.param import Param
from airflow.operators.python import PythonOperator, ShortCircuitOperator

# Ajoute /opt/airflow au chemin pour que Python trouve le package 'src'
project_root = Path(__file__).parent.parent  # remonte de dags/ vers /opt/airflow
if str(project_root) not in sys.path:
    sys.path.insert(0, str(project_root))

from src.collector.airflow_events import collect_failure, collect_success
from src.pipeline.closing_tasks import (
    gold_daily_account_summary, gold_daily_merchant_summary, gold_reconciliation_check,
    lineage_update, notify_completion, quality_check_transactions, report_export,
)
from src.pipeline.validation import (
    GOLD_VALIDATION_CASES, IMPORTED_SCENARIO, VALIDATION_CASES, prepare_source,
    rejected_table, transaction_source, transaction_table, validation_case,
)
from src.prediction.airflow_score import predict_silver
from src.prediction.memory_risk import DEMO_DELAY_SECONDS, MEMORY_BUDGETS, SimulatedMemoryPressure, simulated_peak
from src.rules.reconciliation import RECOVERY_GATE_TASK, RECONCILIATION_TASK, check_recovery_allowed
from src.rules.source import check_source
from src.utils.logging import get_logger

log = get_logger("dag_daily_close")


class MemoryDemoFailure(SimulatedMemoryPressure, AirflowFailException):
    pass


# ---------------------------------------------------------------------------
# Tâches
# ---------------------------------------------------------------------------

def extract_transactions(**context) -> dict:
    """Vérifie que le fichier source est présent et lisible."""
    import pandas as pd

    path = prepare_source(context)
    check_source(path)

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
        .option("inferSchema", validation_case(context) != IMPORTED_SCENARIO)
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
    from src.pipeline.silver.transform import (
        check_bronze_amounts, check_bronze_duplicates, clean_transactions, save_silver,
    )
    from src.pipeline.spark_session import get_spark

    if budget := MEMORY_BUDGETS.get(validation_case(context)):
        raw = context["ti"].xcom_pull(task_ids="bronze_ingest")
        peak = simulated_peak(raw["bronze_count"], raw["file_size_mb"])
        if peak > budget:
            sleep(DEMO_DELAY_SECONDS)
            raise MemoryDemoFailure(peak, budget)

    spark = get_spark("DAG-Silver")
    try:
        df = spark.read.format("delta").load(str(transaction_table(context, "bronze")))
        clean_transactions(df)  # Vérifie le schéma avant les contrôles de contenu.
        check_bronze_duplicates(df)
        check_bronze_amounts(df)
        counts = save_silver(df, transaction_table(context, "silver"), rejected_table(context))
    finally:
        failure_in_progress = sys.exc_info()[0] is not None
        try:
            spark.stop()
        except Exception:
            if not failure_in_progress:
                raise
            log.warning("Impossible d'arrêter Spark après l'échec Silver", exc_info=True)
    log.info("Silver : %(silver_count)d lignes, %(rejected_count)d rejetées", counts)
    return counts


def continue_to_gold(**context) -> bool:
    return validation_case(context) in (None, *GOLD_VALIDATION_CASES)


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
            description=(
                "off pour la clôture habituelle, nominal et missing_amount pour les tests Silver, "
                "full_gold pour exporter un échantillon de la source, "
                "gold_balanced et gold_mismatch pour tester la réconciliation, "
                "imported_csv pour traiter le fichier transmis par Prevyn."
            ),
        ),
    },
    default_args={
        "owner": "datarescue",
        "retries": 1,
        "retry_delay": dt.timedelta(minutes=2),
    },
) as dag:

    t1_extract = PythonOperator(
        task_id="extract_transactions", python_callable=extract_transactions, on_failure_callback=collect_failure,
    )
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
    # Rien n'est publié tant que R7 n'a pas validé la clôture.
    t7_reconciliation >> recovery_gate >> [t8_lineage, t9_report]
    [t8_lineage, t9_report] >> t10_notify
