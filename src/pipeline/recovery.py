"""Journal des approbations humaines de reprise R1."""

import hashlib
import json
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

from pydantic import AwareDatetime, BaseModel

from src.collector.airflow_events import run_record_path
from src.pipeline.silver.sandbox import SANDBOX_DAG_ID, SANDBOX_TASK_ID, SandboxValidation, repair_plan
from src.pipeline.validation import RECOVERY_DIR

RECOVERY_DAG_ID = "datarescue_schema_recovery"
PREPARE_TASK = "prepare_recovery"
COMPLETION_TASK = "notify_completion"
APPROVALS_DB = RECOVERY_DIR / "approvals.sqlite"


class RecoveryApproval(BaseModel):
    run_id: str
    sandbox_run_id: str
    sandbox: SandboxValidation
    approved_by: str
    approved_at: AwareDatetime
    submitted_at: AwareDatetime | None = None


def read_sandbox_validation(incidents: Path, sandbox_run_id: str) -> SandboxValidation:
    path = run_record_path(incidents, SANDBOX_DAG_ID, sandbox_run_id, SANDBOX_TASK_ID)
    try:
        record = json.loads(path.read_bytes())
        expected = {"dag_id": SANDBOX_DAG_ID, "task_id": SANDBOX_TASK_ID, "run_id": sandbox_run_id,
                    "status": "success"}
        if not isinstance(record, dict) or any(record.get(key) != value for key, value in expected.items()):
            raise ValueError("Résultat de test invalide.")
        return SandboxValidation.model_validate(record.get("sandbox_validation"))
    except (OSError, ValueError) as exc:
        raise ValueError("La reprise exige un test R1 validé en bac à sable.") from exc


def approve_recovery(database: Path, sandbox_run_id: str, sandbox: SandboxValidation,
                     approved_by: str) -> RecoveryApproval:
    identity = hashlib.sha256(sandbox.source_run_id.encode("utf-8")).hexdigest()
    run_id = f"recovery-r1-{identity}"
    if sandbox.bronze_version:
        run_id += f"-v{sandbox.bronze_version}"
    approval = RecoveryApproval(
        run_id=run_id, sandbox_run_id=sandbox_run_id, sandbox=sandbox,
        approved_by=approved_by, approved_at=datetime.now(timezone.utc),
    )
    database.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(database)) as connection, connection:
        connection.execute("""
            CREATE TABLE IF NOT EXISTS recovery_approvals (
                run_id TEXT PRIMARY KEY,
                approval TEXT NOT NULL,
                submitted_at TEXT
            )
        """)
        connection.execute("""
            INSERT INTO recovery_approvals (run_id, approval) VALUES (?, ?)
            ON CONFLICT (run_id) DO NOTHING
        """, (approval.run_id, approval.model_dump_json()))
        row = connection.execute(
            "SELECT approval, submitted_at FROM recovery_approvals WHERE run_id = ?", (approval.run_id,),
        ).fetchone()
        recorded = decode_approval(row)
    if recorded.sandbox_run_id != sandbox_run_id or recorded.sandbox != sandbox:
        raise ValueError("Une reprise existe déjà pour cet incident avec un autre test en bac à sable.")
    return recorded


def decode_approval(row: tuple[str, str | None]) -> RecoveryApproval:
    payload, submitted_at = row
    return RecoveryApproval.model_validate({**json.loads(payload), "submitted_at": submitted_at})


def list_recovery_approvals(database: Path) -> dict[str, RecoveryApproval]:
    if not database.is_file():
        return {}
    with closing(sqlite3.connect(database)) as connection:
        if not connection.execute(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'recovery_approvals'",
        ).fetchone():
            return {}
        approvals = map(decode_approval, connection.execute("SELECT approval, submitted_at FROM recovery_approvals"))
        return {approval.run_id: approval for approval in approvals}


def mark_recovery_submitted(database: Path, run_id: str) -> None:
    with closing(sqlite3.connect(database)) as connection, connection:
        connection.execute("""
            UPDATE recovery_approvals SET submitted_at = COALESCE(submitted_at, ?) WHERE run_id = ?
        """, (datetime.now(timezone.utc).isoformat(), run_id))


def require_recovery_approval(database: Path, incidents: Path, run_id: str) -> RecoveryApproval:
    approval = list_recovery_approvals(database).get(run_id)
    if approval is None:
        raise ValueError("Approbation humaine introuvable pour cette reprise.")
    if read_sandbox_validation(incidents, approval.sandbox_run_id) != approval.sandbox:
        raise ValueError("Le résultat du bac à sable a changé depuis l’approbation.")
    check_repair_evidence(incidents, approval.sandbox)
    return approval


def check_repair_evidence(incidents: Path, sandbox: SandboxValidation) -> None:
    column = sandbox.source_column if sandbox.repair_kind == "rename" else None
    diagnosis = repair_plan(incidents, sandbox.source_run_id, True, column, sandbox.repair_kind)
    if diagnosis["source_scenario"] != sandbox.source_scenario:
        raise ValueError("La source de l’incident a changé depuis la validation.")
