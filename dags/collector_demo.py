"""Démonstration du collecteur avec une copie en mémoire de l'en-tête CSV."""

import csv
from datetime import datetime, timezone
from pathlib import Path

from airflow import DAG
from airflow.models.param import Param
from airflow.operators.python import PythonOperator

from src.collector.airflow_events import collect_failure, collect_success
from src.pipeline.silver.schema import null_rates, validate_silver_schema
from src.prediction.airflow_score import predict_silver

SOURCE = Path(__file__).resolve().parents[1] / "data" / "raw" / "transactions.csv"


def read_demo_metrics() -> dict:
    with SOURCE.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.reader(stream)
        columns = next(reader, [])
        count, empty_cells = 0, dict.fromkeys(columns, 0)
        for row in reader:
            count += 1
            for column, value in zip(columns, row):
                empty_cells[column] += value == ""
    return {
        "bronze_count": count,
        "file_size_mb": SOURCE.stat().st_size / 1_000_000,
        **null_rates(empty_cells, count),
    }


def check_demo_header(params) -> None:
    with SOURCE.open(encoding="utf-8-sig", newline="") as stream:
        columns = next(csv.reader(stream), [])
    if params["rename_amount"]:
        columns = ["amount_renamed" if name == "amount" else name for name in columns]
    validate_silver_schema(columns)


with DAG(
    dag_id="datarescue_collector_demo",
    description="Teste le collecteur Silver sur un en-tête normal ou avec une colonne renommée",
    start_date=datetime(2024, 1, 1, tzinfo=timezone.utc),
    schedule=None,
    catchup=False,
    tags=["datarescue", "demo"],
    params={"rename_amount": Param(False, type="boolean", title="Simuler le renommage de amount")},
) as dag:
    metrics = PythonOperator(task_id="demo_bronze_metrics", python_callable=read_demo_metrics, retries=0)
    prediction = PythonOperator(
        task_id="predict_silver_failure",
        python_callable=predict_silver,
        op_kwargs={"bronze_task_id": "demo_bronze_metrics", "target_task_id": "silver_schema_demo"},
        do_xcom_push=False,
        retries=0,
    )
    schema = PythonOperator(
        task_id="silver_schema_demo",
        python_callable=check_demo_header,
        on_success_callback=collect_success,
        on_failure_callback=collect_failure,
        retries=0,
    )
    metrics >> prediction >> schema
