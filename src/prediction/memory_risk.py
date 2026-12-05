"""Prévision expérimentale de la pression mémoire sur charges simulées."""

import math
import random
from datetime import datetime, timezone
from functools import lru_cache

MEMORY_BUDGETS = {"memory_pressure": 16, "memory_safe": 256}
MIN_ACTION_SECONDS = 5
DEMO_DELAY_SECONDS = 8
THRESHOLD = 0.5


def simulated_peak(rows: int, size_mb: float) -> float:
    return 48 + 0.045 * rows + 1.4 * size_mb


def features(rows: int, size_mb: float, budget_mb: int) -> tuple[float, ...]:
    return (1.0, rows / 1000, size_mb / 2, budget_mb / 128)


def probability(weights: tuple[float, ...], sample: tuple[float, ...]) -> float:
    logit = max(-40.0, min(40.0, sum(weight * value for weight, value in zip(weights, sample))))
    return 1 / (1 + math.exp(-logit))


def sample_history(seed: int, count: int):
    rng = random.Random(seed)
    for _ in range(count):
        rows, size, budget = rng.randint(4, 4200), rng.uniform(0, 8), rng.randint(24, 300)
        actual_peak = simulated_peak(rows, size) + rng.gauss(0, 12)
        yield rows, size, budget, int(actual_peak > budget)


@lru_cache(maxsize=1)
def train_memory_model() -> tuple[float, ...]:
    observations = [(features(rows, size, budget), failed)
                    for rows, size, budget, failed in sample_history(40, 1000)]
    weights = (0.0,) * 4
    for _ in range(240):
        gradient = [0.0] * 4
        for sample, failed in observations:
            error = probability(weights, sample) - failed
            for index, value in enumerate(sample):
                gradient[index] += error * value
        weights = tuple(weight - 0.5 * change / len(observations) for weight, change in zip(weights, gradient))
    return weights


def memory_prediction(metrics: dict, scenario: str) -> dict | None:
    budget = MEMORY_BUDGETS.get(scenario)
    if budget is None:
        return None
    rows, size = metrics["bronze_count"], metrics["file_size_mb"]
    score = probability(train_memory_model(), features(rows, size, budget))
    return {"score": score, "threshold": THRESHOLD, "alert": score >= THRESHOLD,
            "input_rows": rows, "file_size_mb": size, "budget_mb": budget,
            "simulated": True, "min_action_seconds": MIN_ACTION_SECONDS}


class SimulatedMemoryPressure(RuntimeError):
    def __init__(self, peak_mb: float, budget_mb: int):
        super().__init__(f"Pression mémoire simulée : {peak_mb:.1f} Mio pour un budget de {budget_mb} Mio.")
        self.diagnostic_evidence = {"error_code": "simulated_memory_pressure", "peak_mb": peak_mb,
                                    "budget_mb": budget_mb, "observed_at": datetime.now(timezone.utc).isoformat()}
