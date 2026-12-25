"""Tâches de clôture partagées par le DAG principal et la reprise Silver."""

from src.pipeline.validation import (
    DOUBLE_ENTRY_CASES, RECOVERY_SCENARIO, pipeline_delta, rejected_table, report_directory, transaction_table,
    validation_case,
)
from src.utils.logging import get_logger

log = get_logger("dag_daily_close")


def quality_check_transactions(**context) -> dict:
    """Contrôles qualité : unicité, nulls, montants."""
    from src.pipeline.silver.transform import check_transaction_quality
    from src.pipeline.spark_session import get_spark

    spark = get_spark("DAG-Quality")
    try:
        df = spark.read.format("delta").load(str(transaction_table(context, "silver")))
        quality = check_transaction_quality(df)
    finally:
        spark.stop()
    log.info("Qualité OK : %d lignes, 0 doublon, 0 null", quality["total"])
    return quality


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


def source_scenario(context: dict) -> str | None:
    """Scénario d'origine des données, y compris pendant une reprise."""
    scenario = validation_case(context)
    if scenario != RECOVERY_SCENARIO:
        return scenario
    from src.pipeline.recovery import PREPARE_TASK

    return context["ti"].xcom_pull(task_ids=PREPARE_TASK)["source_scenario"]


def gold_reconciliation_check(**context) -> dict:
    """Contrôle R7 : aucune transaction perdue entre la source et Gold."""
    from src.pipeline.gold.aggregate import build_reconciliation_check, summarize_reconciliation
    from src.pipeline.spark_session import get_spark
    from src.utils.logging import get_logger

    log = get_logger("dag_gold_recon")
    spark = get_spark("DAG-Gold-Recon")

    try:
        source, rejected, accounts = (
            spark.read.format("delta").load(str(path)) for path in (
                transaction_table(context, "bronze"), rejected_table(context),
                pipeline_delta(context, "gold", "daily_account_summary"),
            )
        )
        recon = build_reconciliation_check(
            source, rejected, accounts, double_entry=source_scenario(context) in DOUBLE_ENTRY_CASES,
        ).cache()
        summary = summarize_reconciliation(recon)
        (
            recon.write
            .format("delta")
            .mode("overwrite")
            .option("overwriteSchema", "true")
            .save(str(pipeline_delta(context, "gold", "reconciliation_check")))
        )
    finally:
        spark.stop()

    log.info("Gold reconciliation_check : %d jours, %d non réconciliés", summary["days"], summary["non_reconciled"])
    return summary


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
