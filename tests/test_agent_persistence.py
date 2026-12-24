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
