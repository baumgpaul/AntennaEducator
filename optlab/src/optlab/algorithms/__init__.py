"""Optimisation algorithms (ask/tell, unit cube, resumable)."""

from __future__ import annotations

import numpy as np

from .base import Optimizer, Param
from .de import DifferentialEvolution
from .firefly import Firefly
from .nelder_mead import NelderMead
from .nsga2 import NSGA2, crowding_distance, non_dominated_sort
from .pso import ParticleSwarm
from .sampling import Sampling

ALGORITHMS: dict[str, type[Optimizer]] = {
    c.key: c for c in (DifferentialEvolution, Firefly, ParticleSwarm, NelderMead, Sampling, NSGA2)
}


def create(key: str, dim: int, seed: int | None = None, start=None, **settings) -> Optimizer:
    if key not in ALGORITHMS:
        raise ValueError(f"unknown algorithm '{key}' (known: {sorted(ALGORITHMS)})")
    return ALGORITHMS[key](dim, np.random.default_rng(seed), start=start, **settings)


def restore(state: dict) -> Optimizer:
    return ALGORITHMS[state["key"]].from_state(state)


def catalog() -> list[dict]:
    return [c.describe() for c in ALGORITHMS.values()]


__all__ = [
    "ALGORITHMS",
    "NSGA2",
    "DifferentialEvolution",
    "Firefly",
    "NelderMead",
    "Optimizer",
    "Param",
    "ParticleSwarm",
    "Sampling",
    "catalog",
    "create",
    "crowding_distance",
    "non_dominated_sort",
    "restore",
]
