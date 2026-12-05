"""Diagnostic de doublons observés avant le nettoyage Silver."""


class DuplicateTransactions(ValueError):
    def __init__(self, duplicate_ids: int, conflicting_ids: int):
        super().__init__(f"{duplicate_ids} identifiants répétés, dont {conflicting_ids} avec des transactions différentes.")
        self.diagnostic_evidence = {
            "error_code": "duplicate_transactions", "duplicate_ids": duplicate_ids, "conflicting_ids": conflicting_ids,
        }


def diagnose_duplicates(evidence: object) -> dict | None:
    if not isinstance(evidence, dict) or evidence.get("error_code") != "duplicate_transactions":
        return None
    duplicates, conflicts = evidence.get("duplicate_ids"), evidence.get("conflicting_ids")
    if type(duplicates) is not int or type(conflicts) is not int or not 0 <= conflicts <= duplicates or duplicates == 0:
        return None
    return {
        "id": "DUP", "label": "Transactions en double",
        "duplicate_ids": duplicates, "conflicting_ids": conflicts,
        "probable_cause": f"{duplicates} identifiants répétés, dont {conflicts} avec des données différentes.",
        "proposed_action": "Faire vérifier les transactions conflictuelles." if conflicts
        else "Retirer les copies identiques et conserver une seule transaction par identifiant.",
        "validation": "Contrôler le nombre de lignes et l’unicité dans le bac à sable avant la reprise.",
    }
