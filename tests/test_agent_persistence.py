from src.agents.persistence import load_agent_analysis, save_agent_analysis


def analysis(run_id="unknown-test", task_id="transform_unknown", model="local"):
    return {
        "dag_id": "datarescue_daily_close", "run_id": run_id, "task_id": task_id,
        "analyzed_at": "2026-12-16T12:00:00+00:00", "model": model,
        "diagnosis": {}, "supervisor": {}, "recovery": None,
    }


def test_agent_analysis_is_atomic_and_overwrites_by_identity(tmp_path):
    directory = tmp_path / "agent_analyses"
    save_agent_analysis(analysis(model="first"), directory)
    save_agent_analysis(analysis(model="second"), directory)
    assert load_agent_analysis(directory, "datarescue_daily_close", "unknown-test", "transform_unknown")["model"] == "second"
    assert len(list(directory.glob("*.json"))) == 1


def test_new_agent_fields_are_persisted_and_reloaded(tmp_path):
    record = analysis()
    record["diagnosis"] = {
        "cause": "nested payload serialization failure",
        "confidence": 0.9,
        "evidence": ["payload imbriqué"],
        "recommended_action": "rename_column",
        "suggested_solution": "Normaliser ou aplatir le payload.",
        "requires_human_review": False,
    }
    record["supervisor"] = {
        "decision": "human_review",
        "action_compatible": False,
        "reason": "Action incompatible.",
    }
    save_agent_analysis(record, tmp_path)
    loaded = load_agent_analysis(tmp_path, record["dag_id"], record["run_id"], record["task_id"])
    assert loaded["diagnosis"]["suggested_solution"] == "Normaliser ou aplatir le payload."
    assert loaded["supervisor"]["action_compatible"] is False
