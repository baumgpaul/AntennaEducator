import numpy as np
import pytest

from optlab import BENCHMARKS, DesignSpace, Variable


def bench_space(key: str, dim: int, start=None) -> DesignSpace:
    b = BENCHMARKS[key]
    return DesignSpace(
        [
            Variable(f"x{i}", b.lower, b.upper, None if start is None else start[i])
            for i in range(dim)
        ]
    )


def bench_eval(key: str, kpi: str = "f"):
    fn = BENCHMARKS[key].fn

    def evaluate(x: np.ndarray):
        kpis = [fn(row) for row in x]
        return np.array([k[kpi] for k in kpis]), kpis

    return evaluate


@pytest.fixture
def space2():
    return bench_space("sphere", 2)
