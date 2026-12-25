"""Traduit les contributions TreeSHAP d'une alerte en causes lisibles et en action proposée."""

QUALITY, FAILURE, VOLUME, DURATION = "quality", "previous_failure", "volume", "duration"
DELAY, MEMORY, CALENDAR, HISTORY = "delay", "memory", "calendar", "history"

GROUPS = {
    "input_null_rate_pct": QUALITY,
    "previous_failed": FAILURE, "previous_retry_count": FAILURE,
    "input_rows": VOLUME, "file_size_mb": VOLUME, "volume_mean_7d": VOLUME, "volume_delta_pct": VOLUME,
    "previous_duration_s": DURATION, "duration_trend_7d_s": DURATION,
    "arrival_delay_min": DELAY,
    "memory_limit_mb": MEMORY, "previous_peak_memory_mb": MEMORY,
    "is_month_end": CALENDAR, "is_payday": CALENDAR, "day_of_week": CALENDAR,
    "history_count": HISTORY,
}
MIN_SHARE = 0.05
DAYS = ("lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche")

ACTIONS = {
    QUALITY: "Contrôler les valeurs vides, demander un fichier corrigé à la source, puis relancer la clôture.",
    FAILURE: "Lire le dernier échec de Silver et vérifier que sa cause est corrigée.",
    VOLUME: "Comparer le nombre de lignes reçues à celui attendu.",
    DURATION: "Vérifier la charge de Spark : le dernier Silver a pesé dans le risque par sa durée.",
    DELAY: "Vérifier auprès de la source que le fichier reçu est complet.",
    MEMORY: "Augmenter la mémoire prévue pour Silver, puis relancer la clôture.",
}
WATCH = "Aucune mesure à corriger n'explique ce score. Surveiller Silver et garder le dossier ouvert."


def number(value: float) -> str:
    return f"{value:,.1f}".rstrip("0").rstrip(".").replace(",", "\u202f").replace(".", ",")


def describe(group: str, features: dict, null_columns: dict) -> str | None:
    """Phrase construite avec les valeurs mesurées. None si rien n'a été mesuré."""
    if group == QUALITY:
        columns = ", ".join(f"{name} ({number(rate)} %)" for name, rate in
                            sorted(null_columns.items(), key=lambda item: -item[1])[:3])
        return f"Valeurs vides dans les colonnes obligatoires : {columns}" if columns else None
    if group == FAILURE and features["previous_failed"]:
        return "Le dernier passage de Silver a échoué"
    if group == VOLUME and features["input_rows"] is not None:
        return f"Volume reçu : {number(features['input_rows'])} lignes"
    if group == DURATION and features["previous_duration_s"] is not None:
        return f"Durée du dernier passage de Silver : {number(features['previous_duration_s'])} s"
    if group == DELAY and features["arrival_delay_min"] is not None:
        return f"Fichier reçu avec {number(features['arrival_delay_min'])} min de retard"
    if group == CALENDAR:
        event = "fin de mois" if features["is_month_end"] else "jour de paie" if features["is_payday"] else None
        return f"Date de la clôture : {event or DAYS[features['day_of_week']]}"
    if group == HISTORY:
        return f"Passages de Silver déjà connus : {features['history_count']}"
    return None


def explain_alert(contributions: dict[str, float], features: dict, null_columns: dict,
                  memory: dict | None = None) -> dict:
    totals: dict[str, float] = {}
    for name, value in contributions.items():
        if name in GROUPS:
            totals[GROUPS[name]] = totals.get(GROUPS[name], 0.0) + value
    pushing = {group: value for group, value in totals.items() if value > 0}
    total = sum(pushing.values())
    reasons = []
    for group, value in sorted(pushing.items(), key=lambda item: -item[1]):
        text = describe(group, features, null_columns)
        if text and value / total >= MIN_SHARE:
            reasons.append({"id": group, "text": text, "share": round(value / total, 3)})
    reasons = reasons[:3]
    if memory and memory["alert"]:
        # Prévision mémoire séparée : elle n'a pas de part dans le score XGBoost.
        reasons.insert(0, {"id": MEMORY, "share": None, "text": (
            f"Mémoire insuffisante prévue pour {number(memory['input_rows'])} lignes "
            f"(budget simulé de {memory['budget_mb']} Mio)"
        )})
    action = next((ACTIONS[reason["id"]] for reason in reasons if reason["id"] in ACTIONS), WATCH)
    return {"reasons": reasons, "proposed_action": action}
