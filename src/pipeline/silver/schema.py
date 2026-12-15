"""Contrat des colonnes lues par le nettoyage Silver du DAG."""

AMOUNT_ALIASES = {"amount_renamed", "transaction_amount", "txn_amount", "montant", "montant_transaction"}

SILVER_COLUMNS = {
    "transaction_id": "long",
    "account_id": "long",
    "card_id": "long",
    "amount": "double",
    "timestamp": "timestamp",
    "merchant_id": "long",
    "mcc": "int",
}


class SilverSchemaError(ValueError):
    def __init__(self, observed_columns: list[str], missing_columns: list[str], *,
                 case_sensitive: bool = True):
        super().__init__(f"Colonnes Silver introuvables : {', '.join(missing_columns)}")
        self.diagnostic_evidence = {
            "error_code": "missing_columns",
            "expected_columns": list(SILVER_COLUMNS),
            "observed_columns": observed_columns,
            "missing_columns": missing_columns,
            "case_sensitive": case_sensitive,
        }

def validate_silver_schema(columns: list[str], *, case_sensitive: bool = True) -> None:
    observed = set(columns if case_sensitive else (column.lower() for column in columns))
    missing = [column for column in SILVER_COLUMNS if column not in observed]
    if missing:
        raise SilverSchemaError(columns, missing, case_sensitive=case_sensitive)
