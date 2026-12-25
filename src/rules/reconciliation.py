"""Décision R7 à partir des résultats de réconciliation Gold."""

from datetime import date as Date

from pydantic import BaseModel, Field, FiniteFloat

from src.rules.catalog import load_catalog

RECONCILIATION_TASK = "gold_reconciliation_check"
RECOVERY_GATE_TASK = "check_recovery_allowed"


class DailyDifference(BaseModel):
    date: Date | None
    total_debits: FiniteFloat
    total_credits: FiniteFloat
    difference: FiniteFloat
    lost_transactions: int = 0
    lost_amount: FiniteFloat = 0


class ReconciliationSummary(BaseModel):
    days: int = Field(strict=True, gt=0)
    non_reconciled: int = Field(strict=True, ge=0)
    examples: list[DailyDifference] = Field(default_factory=list)

    def verify_counts(self) -> None:
        if self.non_reconciled > self.days or len(self.examples) > self.non_reconciled:
            raise ValueError("Le compte des écarts de réconciliation est incohérent.")


def check_recovery_allowed(ti) -> None:
    """Bloque la suite du DAG sans réessai automatique si Gold signale un écart."""
    require_balanced(ti.xcom_pull(task_ids=RECONCILIATION_TASK))


def require_balanced(raw: object) -> None:
    from airflow.exceptions import AirflowFailException

    try:
        summary = ReconciliationSummary.model_validate(raw)
        summary.verify_counts()
    except ValueError as exc:
        raise AirflowFailException("Reprise refusée : réconciliation Gold absente ou incohérente.") from exc
    if summary.non_reconciled:
        error = AirflowFailException(
            f"R7 · Reprise refusée : {summary.non_reconciled} jour(s) non réconcilié(s). Revue humaine requise."
        )
        error.diagnostic_evidence = {
            "error_code": load_catalog()["r7"].error_code,
            **summary.model_dump(mode="json"),
        }
        raise error


def diagnose_reconciliation(evidence: object) -> dict | None:
    if not isinstance(evidence, dict):
        return None
    rule = load_catalog()["r7"]
    if evidence.get("error_code") != rule.error_code:
        return None
    try:
        summary = ReconciliationSummary.model_validate(evidence)
        summary.verify_counts()
    except ValueError:
        return None
    if not summary.non_reconciled:
        return None
    return {
        **rule.model_dump(exclude={"error_code"}),
        **summary.model_dump(mode="json"),
        "recovery_allowed": False,
        "escalation": "human_review_required",
    }
