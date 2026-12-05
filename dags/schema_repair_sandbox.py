"""Teste le correctif R1 dans un espace Delta séparé."""

from datetime import datetime, timezone

from airflow import DAG
from airflow.models.param import Param
from airflow.operators.python import PythonOperator

from src.collector.airflow_events import INCIDENTS_DIR, collect_task_result
from src.pipeline.silver.sandbox import SANDBOX_DAG_ID, SANDBOX_TASK_ID, repair_plan, validate_schema_repair


def validate_amount_mapping(params, run_id) -> dict:
    source_run_id = params["source_run_id"]
    diagnosis = repair_plan(INCIDENTS_DIR, source_run_id, params["confirm_mapping"],
                            params["source_column"], params["repair_kind"])
    return validate_schema_repair(source_run_id, run_id, diagnosis).model_dump(mode="json")


def collect_validation(context: dict) -> None:
    validation = context["task_instance"].xcom_pull(task_ids=SANDBOX_TASK_ID)
    collect_task_result(context, "success", sandbox_validation=validation)


def collect_validation_failure(context: dict) -> None:
    collect_task_result(context, "failed", source_run_id=context["params"].get("source_run_id"))


with DAG(
    dag_id=SANDBOX_DAG_ID,
    description="Valide en bac à sable la correction R1 du schéma Silver",
    start_date=datetime(2024, 1, 1, tzinfo=timezone.utc),
    schedule=None,
    catchup=False,
    max_active_runs=1,
    tags=["datarescue", "sandbox"],
    params={
        "source_run_id": Param("", type="string", maxLength=250, title="Identifiant du run Silver en échec"),
        "confirm_mapping": Param(False, type="boolean", title="Confirmer le renommage vers amount"),
        "source_column": Param(None, type=["null", "string"], maxLength=128, title="Colonne source du montant"),
        "repair_kind": Param("rename", enum=["rename", "deduplicate"], title="Correctif à vérifier"),
    },
) as dag:
    PythonOperator(
        task_id=SANDBOX_TASK_ID,
        python_callable=validate_amount_mapping,
        retries=0,
        on_success_callback=collect_validation,
        on_failure_callback=collect_validation_failure,
    )
