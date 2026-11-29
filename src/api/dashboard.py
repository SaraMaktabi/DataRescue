"""Interface locale de consultation des expériences de prédiction."""

import csv
import hashlib
import io
import json
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "data" / "prediction"
EXPERIMENT = DATA / "xgb_detection"
app = FastAPI(title="DataRescue")

SIMULATED_DIAGNOSES = {
    "memory_pressure": (
        "Pression mémoire",
        "Vérifier l’utilisation mémoire et le volume de données traité.",
        "Pic mémoire simulé de {observed_peak_memory_mb} Mo pour une limite de {memory_limit_mb} Mo.",
    ),
    "source_quality": (
        "Qualité des données source",
        "Contrôler les valeurs manquantes dans le fichier source.",
        "Taux de valeurs manquantes de {input_null_rate_pct} % dans les données simulées.",
    ),
    "source_delay": (
        "Retard de la source",
        "Vérifier l’heure de livraison du fichier source.",
        "Retard d’arrivée simulé de {arrival_delay_min} min.",
    ),
}


def read_csv(path: Path) -> list[dict]:
    with path.open(encoding="utf-8-sig", newline="") as stream:
        return list(csv.DictReader(stream))


def load_diagnostics(history_path: Path, expected_sha256: str | None) -> dict:
    try:
        contents = history_path.read_bytes()
    except FileNotFoundError:
        return {}
    if hashlib.sha256(contents).hexdigest() != expected_sha256:
        return {}

    diagnostics = {}
    with io.StringIO(contents.decode("utf-8-sig"), newline="") as stream:
        for row in csv.DictReader(stream):
            rule = SIMULATED_DIAGNOSES.get(row.get("simulated_cause"))
            if row.get("failed") != "1" or rule is None:
                continue
            cause, check, evidence = rule
            diagnostics[row["run_id"]] = {
                "cause": cause, "evidence": evidence.format_map(row), "check": check,
            }
    return diagnostics


@app.get("/api/dashboard")
def dashboard() -> dict:
    try:
        report = json.loads((EXPERIMENT / "report.json").read_text(encoding="utf-8"))
        predictions = read_csv(EXPERIMENT / "test_predictions.csv")
    except FileNotFoundError as exc:
        raise HTTPException(503, "Le rapport XGBoost et les prédictions du test sont requis.") from exc

    try:
        explanations = read_csv(EXPERIMENT / "shap_alerts.csv")
    except FileNotFoundError:
        explanations = []
    try:
        comparison = read_csv(DATA / "model_comparison" / "comparison.csv")
    except FileNotFoundError:
        comparison = []
    diagnostics = load_diagnostics(DATA / "mon_test.csv", report.get("input_sha256"))

    return {
        "period": report["splits"]["test"],
        "metrics": report["test"]["selected_threshold"],
        "threshold": report["operating_point"]["threshold"],
        "predictions": [
            {
                "run_id": row["run_id"], "date": row["date"], "task": row["task_id"],
                "score": float(row["failure_score"]), "alert": row["selected_alert"] == "1",
                "failed": row["failed"] == "1",
                "diagnostic": diagnostics.get(row["run_id"]) if row["failed"] == "1" else None,
            }
            for row in predictions
        ],
        "explanations": {
            row["run_id"]: [row[key] for key in ("facteur_1", "facteur_2", "facteur_3") if row[key]]
            for row in explanations
        },
        "comparison": comparison,
    }


app.mount("/", StaticFiles(directory=ROOT / "frontend" / "dist", html=True, check_dir=False))
