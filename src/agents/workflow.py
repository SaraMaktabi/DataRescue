"""Small orchestration function for the three local agents."""

import json

from src.agents.agents import diagnosis_agent, recovery_agent, supervisor_agent
from src.agents.config import AGENT_MODEL


def run_agents(incident: dict) -> dict:
    diagnosis = diagnosis_agent(incident)
    supervisor = supervisor_agent(incident, diagnosis)
    recovery = (
        recovery_agent(incident, diagnosis)
        if supervisor.decision == "recovery" and supervisor.action_compatible
        else None
    )
    return {
        "diagnosis": diagnosis.model_dump(),
        "supervisor": supervisor.model_dump(),
        "recovery": recovery.model_dump() if recovery else None,
        "model": AGENT_MODEL,
    }


if __name__ == "__main__":
    demo_incident = {
        "task": "silver_clean", "status": "failed", "error": "Missing column amount",
        "expected_columns": ["transaction_id", "amount", "timestamp"],
        "observed_columns": ["transaction_id", "transaction_amount", "timestamp"],
    }
    result = run_agents(demo_incident)
    print(f"MODEL\n{result['model']}\n\nDIAGNOSIS\n{json.dumps(result['diagnosis'], ensure_ascii=False, indent=2)}")
    print(f"\nSUPERVISOR\n{json.dumps(result['supervisor'], ensure_ascii=False, indent=2)}")
    print(f"\nRECOVERY\n{json.dumps(result['recovery'], ensure_ascii=False, indent=2)}")
