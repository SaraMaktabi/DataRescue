"""Démonstration isolée de la décision R7 à partir d'un résultat Gold simulé."""

from datetime import datetime, timezone

from airflow import DAG
from airflow.models.param import Param
from airflow.operators.empty import EmptyOperator
from airflow.operators.python import PythonOperator

from src.collector.airflow_events import collect_failure, collect_success
from src.rules.reconciliation import RECOVERY_GATE_TASK, RECONCILIATION_TASK, check_recovery_allowed


def demo_reconciliation(params) -> dict:
    mismatch = params["simulate_mismatch"]
    return {
        "days": 1,
        "non_reconciled": int(mismatch),
        "examples": [{
            "date": "2026-11-30",
            "total_debits": 100.0,
            "total_credits": 75.0,
            "difference": -25.0,
        }] if mismatch else [],
    }


with DAG(
    dag_id="datarescue_reconciliation_demo",
    description="Montre la décision R7 avec ou sans écart de réconciliation",
    start_date=datetime(2024, 1, 1, tzinfo=timezone.utc),
    schedule=None,
    catchup=False,
    tags=["datarescue", "demo"],
    params={"simulate_mismatch": Param(True, type="boolean", title="Simuler un écart débits/crédits")},
) as dag:
    gold = PythonOperator(task_id=RECONCILIATION_TASK, python_callable=demo_reconciliation)
    gate = PythonOperator(
        task_id=RECOVERY_GATE_TASK,
        python_callable=check_recovery_allowed,
        retries=0,
        on_success_callback=collect_success,
        on_failure_callback=collect_failure,
    )
    gold >> gate >> EmptyOperator(task_id="notify_completion")
