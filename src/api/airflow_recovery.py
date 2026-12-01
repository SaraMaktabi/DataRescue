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


def submit_recovery(root: Path, run_id: str) -> None:
    defaults = dotenv_values(root / ".env")
    base_url = os.environ.get("DATARESCUE_AIRFLOW_URL") or defaults.get("DATARESCUE_AIRFLOW_URL") or "http://localhost:8080"
    user = os.environ.get("DATARESCUE_AIRFLOW_USER") or defaults.get("DATARESCUE_AIRFLOW_USER")
    password = os.environ.get("DATARESCUE_AIRFLOW_PASSWORD") or defaults.get("DATARESCUE_AIRFLOW_PASSWORD")
    if not user or not password:
        raise AirflowUnavailable("Renseigne les identifiants Airflow dans la configuration de Prevyn.")
    auth = base64.b64encode(f"{user}:{password}".encode("utf-8")).decode("ascii")
    headers = {"Authorization": f"Basic {auth}", "Content-Type": "application/json", "Accept": "application/json"}
    endpoint = f"{base_url.rstrip('/')}/api/v1/dags/{RECOVERY_DAG_ID}/dagRuns"
    conf = {"approval_run_id": run_id}
    payload = json.dumps({"dag_run_id": run_id, "conf": conf}).encode("utf-8")
    try:
        try:
            with urlopen(Request(endpoint, payload, headers), timeout=8) as response:
                run = json.load(response)
        except HTTPError as exc:
            if exc.code != 409:
                raise
            with urlopen(Request(f"{endpoint}/{quote(run_id, safe='')}", headers=headers), timeout=8) as response:
                run = json.load(response)
        if run.get("dag_run_id") != run_id or run.get("conf") != conf:
            raise AirflowUnavailable("Le run Airflow existant ne correspond pas à cette approbation.")
    except HTTPError as exc:
        raise AirflowUnavailable(f"Airflow a refusé le déclenchement (HTTP {exc.code}).") from exc
    except (URLError, TimeoutError, ValueError) as exc:
        raise AirflowUnavailable("Airflow est indisponible. L’approbation est enregistrée et l’envoi peut être réessayé.") from exc
