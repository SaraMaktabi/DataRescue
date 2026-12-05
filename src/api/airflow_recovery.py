"""Déclenche la reprise via l’API stable d’Airflow après enregistrement de l’approbation."""

import base64
import json
import os
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import quote
from urllib.request import Request, urlopen

from dotenv import dotenv_values

from src.pipeline.recovery import RECOVERY_DAG_ID


class AirflowUnavailable(RuntimeError):
    pass


def airflow_request(root: Path, path: str, method: str = "GET", body: dict | None = None) -> dict:
    defaults = dotenv_values(root / ".env")
    base_url = os.environ.get("DATARESCUE_AIRFLOW_URL") or defaults.get("DATARESCUE_AIRFLOW_URL") or "http://localhost:8080"
    user = os.environ.get("DATARESCUE_AIRFLOW_USER") or defaults.get("DATARESCUE_AIRFLOW_USER")
    password = os.environ.get("DATARESCUE_AIRFLOW_PASSWORD") or defaults.get("DATARESCUE_AIRFLOW_PASSWORD")
    if not user or not password:
        raise AirflowUnavailable("Renseigne les identifiants Airflow dans la configuration de Prevyn.")
    auth = base64.b64encode(f"{user}:{password}".encode("utf-8")).decode("ascii")
    headers = {"Authorization": f"Basic {auth}", "Content-Type": "application/json", "Accept": "application/json"}
    endpoint = f"{base_url.rstrip('/')}/api/v1/{path}"
    payload = json.dumps(body).encode("utf-8") if body is not None else None
    with urlopen(Request(endpoint, payload, headers, method=method), timeout=8) as response:
        return json.load(response)


def submit_run(root: Path, dag_id: str, run_id: str, conf: dict) -> None:
    dag_path = f"dags/{dag_id}"
    runs_path = f"{dag_path}/dagRuns"
    try:
        if airflow_request(root, dag_path).get("is_paused"):
            airflow_request(root, dag_path + "?update_mask=is_paused", "PATCH", {"is_paused": False})
        try:
            run = airflow_request(root, runs_path, "POST", {"dag_run_id": run_id, "conf": conf})
        except HTTPError as exc:
            if exc.code != 409:
                raise
            run = airflow_request(root, f"{runs_path}/{quote(run_id, safe='')}")
        if run.get("dag_run_id") != run_id or run.get("conf") != conf:
            raise AirflowUnavailable("L’exécution Airflow existante ne correspond pas à cette demande.")
    except HTTPError as exc:
        raise AirflowUnavailable(f"Airflow a refusé le déclenchement (HTTP {exc.code}).") from exc
    except (URLError, TimeoutError, ValueError) as exc:
        raise AirflowUnavailable("Airflow est indisponible. Vérifie que les services sont démarrés, puis réessaie.") from exc


def submit_recovery(root: Path, run_id: str) -> None:
    submit_run(root, RECOVERY_DAG_ID, run_id, {"approval_run_id": run_id})
