"""Export du XGBoost standard pour le scoring dans le conteneur Airflow."""

import argparse
import hashlib
import json
import math
from pathlib import Path

from src.prediction.generate_history import FEATURE_COLUMNS

NUMERIC = tuple(column for column in FEATURE_COLUMNS if column != "task_id")
MODEL_DIR = Path(__file__).resolve().parents[2] / "data" / "prediction" / "xgb_detection"
ARTIFACT = MODEL_DIR / "airflow_xgb.json"


def export(model_dir: Path, output: Path) -> None:
    import joblib

    report = json.loads((model_dir / "report.json").read_text(encoding="utf-8"))
    if (report["model_kind"] != "xgboost"
            or report.get("feature_profile", "standard") != "standard"
            or report["features"] != list(FEATURE_COLUMNS)):
        raise ValueError("Un modèle XGBoost standard DataRescue est requis.")
    model_file = model_dir / "model.joblib"
    model = joblib.load(model_file)  # Uniquement un artefact d'entraînement de confiance.
    preprocessing = model.named_steps["preprocessing"]
    imputer = preprocessing.named_transformers_["numeric"]
    encoder = preprocessing.named_transformers_["task"]
    booster = model.named_steps["classifier"].get_booster()
    if preprocessing.sparse_output_:
        raise ValueError("Cet export attend un prétraitement dense.")
    artifact = {
        "format_version": 1,
        "source_model_sha256": hashlib.sha256(model_file.read_bytes()).hexdigest(),
        "threshold": report["operating_point"]["threshold"],
        "numeric_features": list(NUMERIC),
        "medians": imputer.statistics_.tolist(),
        "missing_indicators": imputer.indicator_.features_.tolist(),
        "task_categories": encoder.categories_[0].tolist(),
        "booster": json.loads(booster.save_raw(raw_format="json")),
    }
    with output.open("x", encoding="utf-8") as stream:
        json.dump(artifact, stream, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


class PortableXGBoost:
    def __init__(self, path: Path):
        from xgboost import Booster

        self.artifact = json.loads(path.read_text(encoding="utf-8"))
        if self.artifact["format_version"] != 1 or self.artifact["numeric_features"] != list(NUMERIC):
            raise ValueError("Format ou contrat de variables XGBoost non pris en charge.")
        self.threshold = float(self.artifact["threshold"])
        if not 0 <= self.threshold <= math.nextafter(1.0, math.inf):
            raise ValueError("Seuil XGBoost invalide.")
        self.model_sha256 = self.artifact["source_model_sha256"]
        self.booster = Booster()
        self.booster.load_model(bytearray(json.dumps(self.artifact["booster"]).encode("utf-8")))
        self.booster.set_param({"nthread": 1})

    def _row(self, features: dict):
        import numpy as np

        values = [features[column] for column in NUMERIC]
        dense = [
            median if value is None else value
            for value, median in zip(values, self.artifact["medians"], strict=True)
        ]
        dense.extend(int(values[index] is None) for index in self.artifact["missing_indicators"])
        dense.extend(int(features["task_id"] == category) for category in self.artifact["task_categories"])
        return np.asarray([dense], dtype=np.float32)

    def score(self, features: dict) -> float:
        result = float(self.booster.inplace_predict(self._row(features))[0])
        if not 0 <= result <= 1:
            raise ValueError("Score XGBoost invalide.")
        return result

    def contributions(self, features: dict) -> dict[str, float]:
        """Part de chaque variable dans le score (TreeSHAP), en log-odds."""
        from xgboost import DMatrix

        names = [*NUMERIC, *(NUMERIC[index] for index in self.artifact["missing_indicators"]),
                 *("task_id" for _ in self.artifact["task_categories"])]
        values = self.booster.predict(DMatrix(self._row(features)), pred_contribs=True)[0]
        totals = dict.fromkeys((*NUMERIC, "task_id"), 0.0)
        for name, value in zip(names, values[:-1], strict=True):
            totals[name] += float(value)
        return totals | {"base": float(values[-1])}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model-dir", type=Path, default=MODEL_DIR)
    parser.add_argument("--output", type=Path, default=ARTIFACT)
    args = parser.parse_args()
    export(args.model_dir, args.output)
    print(args.output)


if __name__ == "__main__":
    main()
