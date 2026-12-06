"""Analytic test functions with known optima (for tests and for trying optimisers in class).

Each returns a dict of KPIs, like a simulation would, so the same cost-function
builder applies. Scalar ones give "f"; the multi-objective ZDT1 gives "f1", "f2".
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable

import numpy as np


def sphere(x: np.ndarray) -> dict[str, float]:
    return {"f": float(np.sum(x**2))}


def rosenbrock(x: np.ndarray) -> dict[str, float]:
    return {"f": float(np.sum(100.0 * (x[1:] - x[:-1] ** 2) ** 2 + (1.0 - x[:-1]) ** 2))}


def rastrigin(x: np.ndarray) -> dict[str, float]:
    return {"f": float(10.0 * len(x) + np.sum(x**2 - 10.0 * np.cos(2 * np.pi * x)))}


def ackley(x: np.ndarray) -> dict[str, float]:
    n = len(x)
    a = -20.0 * np.exp(-0.2 * np.sqrt(np.sum(x**2) / n))
    b = -np.exp(np.sum(np.cos(2 * np.pi * x)) / n)
    return {"f": float(a + b + 20.0 + np.e)}


def himmelblau(x: np.ndarray) -> dict[str, float]:
    return {"f": float((x[0] ** 2 + x[1] - 11) ** 2 + (x[0] + x[1] ** 2 - 7) ** 2)}


def zdt1(x: np.ndarray) -> dict[str, float]:
    f1 = float(x[0])
    g = 1.0 + 9.0 * float(np.sum(x[1:])) / max(len(x) - 1, 1)
    return {"f1": f1, "f2": float(g * (1.0 - np.sqrt(f1 / g)))}


@dataclass(frozen=True)
class Benchmark:
    key: str
    label: str
    description: str
    fn: Callable[[np.ndarray], dict[str, float]]
    lower: float
    upper: float
    kpis: tuple[str, ...] = ("f",)
    fixed_dim: int | None = None  # None: any dimension >= 2
    optima: tuple[tuple[float, ...], ...] = field(default=())  # 2D minimisers where known
    optimum_value: float = 0.0


BENCHMARKS: dict[str, Benchmark] = {
    b.key: b
    for b in (
        Benchmark("sphere", "Sphere", "Smooth bowl, minimum 0 at the origin.", sphere, -5, 5),
        Benchmark(
            "rosenbrock",
            "Rosenbrock",
            "Curved narrow valley, minimum 0 at (1, ..., 1). Easy to find the valley, hard to follow it.",
            rosenbrock,
            -2,
            2,
            optima=((1.0, 1.0),),
        ),
        Benchmark(
            "rastrigin",
            "Rastrigin",
            "Bowl covered with many local minima; global minimum 0 at the origin.",
            rastrigin,
            -5.12,
            5.12,
        ),
        Benchmark("ackley", "Ackley", "Flat outer region, deep hole at the origin.", ackley, -5, 5),
        Benchmark(
            "himmelblau",
            "Himmelblau",
            "Four equally good minima (value 0): does the optimiser find one or all?",
            himmelblau,
            -5,
            5,
            fixed_dim=2,
            optima=(
                (3.0, 2.0),
                (-2.805118, 3.131312),
                (-3.779310, -3.283186),
                (3.584428, -1.848126),
            ),
        ),
        Benchmark(
            "zdt1",
            "ZDT1 (two objectives)",
            "Two conflicting objectives; Pareto front f2 = 1 - sqrt(f1) for x2..xd = 0.",
            zdt1,
            0,
            1,
            kpis=("f1", "f2"),
        ),
    )
}
