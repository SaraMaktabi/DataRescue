"""Règle R6 : taux anormal de montants vides ou illisibles avant Silver."""

from pydantic import BaseModel, Field, ValidationError

from src.rules.catalog import load_catalog

# Même seuil que la baseline de prédiction pour le taux de valeurs nulles.
MAX_UNREADABLE_PCT = 5.0


class AmountEvidence(BaseModel):
    error_code: str
    rows: int = Field(strict=True, gt=0)
    unreadable: int = Field(strict=True, gt=0)


class UnreadableAmounts(ValueError):
    def __init__(self, rows: int, unreadable: int):
        super().__init__(f"{unreadable} montants vides ou illisibles sur {rows} transactions.")
        self.diagnostic_evidence = {"error_code": "unreadable_amounts", "rows": rows, "unreadable": unreadable}


def check_amount_rate(rows: int, unreadable: int) -> None:
    if rows and 100 * unreadable / rows > MAX_UNREADABLE_PCT:
        raise UnreadableAmounts(rows, unreadable)


def diagnose_amounts(evidence: object) -> dict | None:
    try:
        amounts = AmountEvidence.model_validate(evidence)
    except ValidationError:
        return None
    rule = load_catalog()["r6"]
    if amounts.error_code != rule.error_code or amounts.unreadable > amounts.rows:
        return None
    rate = f"{100 * amounts.unreadable / amounts.rows:.1f}".replace(".", ",")
    return {
        **rule.model_dump(exclude={"error_code"}),
        "probable_cause": (
            f"{amounts.unreadable} montants sur {amounts.rows} ({rate} %) sont vides ou illisibles, "
            f"pour un seuil de {MAX_UNREADABLE_PCT:g} %. L’extraction source est probablement défaillante."
        ),
        "rows": amounts.rows, "unreadable": amounts.unreadable,
    }
