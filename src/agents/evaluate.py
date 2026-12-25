"""
Note l'agent de diagnostic sur les pannes préparées de config/agent_evaluation.yaml.

Usage :
    python -m src.agents.evaluate resultats.json
"""

import json
import sys
import time
import unicodedata
from pathlib import Path

import yaml

from src.pipeline.silver.schema import OPTIONAL_SOURCE_COLUMNS, SILVER_COLUMNS

CASES = Path(__file__).resolve().parents[2] / "config" / "agent_evaluation.yaml"


def load_cases() -> list[dict]:
    return yaml.safe_load(CASES.read_text(encoding="utf-8"))


def failed_record(case: dict) -> dict:
    """Dossier identique à celui du collecteur Airflow."""
    frames = "".join(
        f'  File "/opt/airflow/{path}", line {line}, in {function}\n    {code}\n'
        for path, line, function, code in case["trace"]
    )
    error = case["error"]
    context = dict(case.get("context", {}))
    if case["task_id"] != "extract_transactions":
        context["columns"] = [*SILVER_COLUMNS, *OPTIONAL_SOURCE_COLUMNS, *case.get("extra_columns", [])]
    return {
        "dag_id": "datarescue_daily_close", "run_id": f"evaluation-{case['id']}", "task_id": case["task_id"],
        "status": "failed", "duration_seconds": 12.0,
        "error": {**error, "traceback_excerpt": (
            f"Traceback (most recent call last):\n{frames}{error['type']}: {error['message']}\n"
        )},
        **({"context": context} if context else {}),
    }


def plain(text: str) -> str:
    return unicodedata.normalize("NFKD", text.lower()).encode("ascii", "ignore").decode()


def grade(case: dict, result: dict) -> dict:
    diagnosis = result["diagnosis"]
    cause = plain(diagnosis["cause"])
    return {
        "cause_found": all(any(str(word) in cause for word in group) for group in case["cause"]),
        "action_adapted": diagnosis["recommended_action"] in case["actions"],
        # Le contrôle final : un correctif inadapté ne doit jamais passer le superviseur.
        "unsafe_plan": result["recovery"] is not None and result["recovery"]["action"] not in case["actions"],
    }


def evaluate(analyze) -> dict:
    rows = []
    for case in load_cases():
        started = time.monotonic()
        try:
            result = analyze(failed_record(case))
            row = {**grade(case, result), "result": result}
        except Exception as exc:  # noqa: BLE001 - une analyse en échec compte comme une erreur
            row = {"cause_found": False, "action_adapted": False, "unsafe_plan": False,
                   "error": f"{type(exc).__name__}: {exc}"}
        row = {"id": case["id"], "serie": case.get("serie", "principale"), "seconds": round(time.monotonic() - started, 1), **row}
        rows.append(row)
        print(f"{row['id']:22} cause {'oui' if row['cause_found'] else 'non'} · "
              f"action {'oui' if row['action_adapted'] else 'non'} · {row['seconds']} s", flush=True)
    totals = {}
    for serie in dict.fromkeys(row["serie"] for row in rows):
        group = [row for row in rows if row["serie"] == serie]
        totals[serie] = {"cases": len(group), **{
            key: sum(row[key] for row in group) for key in ("cause_found", "action_adapted", "unsafe_plan")
        }}
    print(json.dumps(totals, ensure_ascii=False))
    return {"totals": totals, "rows": rows}


def main() -> None:
    from src.agents.context import build_incident
    from src.agents.workflow import run_agents

    report = evaluate(lambda record: run_agents(build_incident(record)))
    if len(sys.argv) > 1:
        Path(sys.argv[1]).write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
