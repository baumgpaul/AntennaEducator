"""Every algorithm reaches known optima of analytic functions within a fixed budget."""

import json

import numpy as np
import pytest
from conftest import bench_eval, bench_space

from optlab import ALGORITHMS, BENCHMARKS, Run, StopCriteria, catalog, create
from optlab.algorithms import crowding_distance, non_dominated_sort

SCALAR = [k for k, c in ALGORITHMS.items() if not c.multi_objective]


def solve(key, bench, dim, budget, seed=0, settings=None, start=None):
    run = Run.create(
        bench_space(bench, dim, start), key, StopCriteria(max_evaluations=budget), settings, seed
    )
    run.run(bench_eval(bench))
    return run


@pytest.mark.parametrize(
    "key, budget, tol",
    [
        ("de", 1500, 1e-6),
        ("pso", 1500, 1e-6),
        ("firefly", 1500, 1e-2),
        ("nelder_mead", 400, 1e-8),
        ("sampling", 2000, 0.5),  # baseline: only roughly near the optimum
    ],
)
def test_sphere_3d(key, budget, tol):
    run = solve(key, "sphere", 3, budget)
    assert run.best_cost < tol


@pytest.mark.parametrize("seed", range(5))
def test_de_rosenbrock_5d(seed):
    """rand/1 (F 0.6, CR 0.9) is robust here; best/1 sometimes stalls near the
    second, local minimum of 5-D Rosenbrock (greedy base vector)."""
    settings = {"population": 30, "CR": 0.9, "F": 0.6, "strategy": "rand1"}
    run = solve("de", "rosenbrock", 5, 15000, seed, settings)
    assert run.best_cost < 1e-3
    assert np.allclose(run.best_x, 1.0, atol=0.05)


def test_nelder_mead_rosenbrock_from_start_point():
    run = solve("nelder_mead", "rosenbrock", 2, 1000, start=[-1.2, 1.0])
    assert run.best_cost < 1e-8
    assert np.allclose(run.best_x, [1, 1], atol=1e-4)


def test_pso_ackley_2d():
    run = solve("pso", "ackley", 2, 2000)
    assert run.best_cost < 1e-4


def test_de_rastrigin_finds_global_minimum_most_seeds():
    hits = sum(
        solve("de", "rastrigin", 2, 2000, s, {"strategy": "rand1"}).best_cost < 1e-4
        for s in range(10)
    )
    assert hits >= 8


def test_firefly_finds_several_himmelblau_minima():
    """With strong absorption the swarm splits into groups around different minima."""
    run = Run.create(
        bench_space("himmelblau", 2),
        "firefly",
        StopCriteria(max_iterations=60),
        {"population": 40, "gamma": 50.0, "alpha": 0.05},
        seed=3,
    )
    run.run(bench_eval("himmelblau"))
    pop = run.space.to_physical(run.optimizer.pop)
    optima = np.array(BENCHMARKS["himmelblau"].optima)
    near = {
        int(np.argmin(np.linalg.norm(optima - p, axis=1)))
        for p in pop
        if np.min(np.linalg.norm(optima - p, axis=1)) < 0.1
    }
    assert len(near) >= 3


def test_nsga2_zdt1_front():
    run = Run.create(
        bench_space("zdt1", 5),
        "nsga2",
        StopCriteria(max_iterations=150),
        {"population": 40},
        seed=1,
    )

    def evaluate(x):
        k = [BENCHMARKS["zdt1"].fn(r) for r in x]
        return np.array([[d["f1"], d["f2"]] for d in k]), k

    run.run(evaluate)
    F = np.array([a["f"] for a in run.archive])
    # generational distance to the true front f2 = 1 - sqrt(f1)
    gd = np.mean(np.abs(F[:, 1] - (1 - np.sqrt(F[:, 0]))))
    assert gd < 0.01
    assert F[:, 0].min() < 0.05 and F[:, 0].max() > 0.9  # spread over the whole front
    assert np.all(non_dominated_sort(F) == 0)


@pytest.mark.parametrize("key", list(ALGORITHMS))
def test_points_stay_in_bounds_and_fixed_variables_stay_fixed(key):
    from optlab import DesignSpace, Variable

    space = DesignSpace(
        [Variable("a", -1, 2), Variable("b", 0, 1, fixed=True, start=0.3), Variable("c", 5, 6)]
    )
    run = Run.create(space, key, StopCriteria(max_evaluations=200), seed=2)
    seen = []

    def evaluate(x):
        seen.append(x.copy())
        f = np.sum((x - 10) ** 2, axis=1)  # optimum outside: pushes against the bounds
        return (np.column_stack([f, -f]) if run.multi_objective else f), None

    run.run(evaluate)
    x = np.vstack(seen)
    assert np.all(x[:, 0] >= -1) and np.all(x[:, 0] <= 2)
    assert np.all(x[:, 2] >= 5) and np.all(x[:, 2] <= 6)
    assert np.all(x[:, 1] == 0.3)


@pytest.mark.parametrize("key", [k for k in ALGORITHMS if k != "nelder_mead"])
def test_start_values_are_the_first_design(key):
    from optlab import DesignSpace, Variable

    space = DesignSpace([Variable("a", 0, 10, start=7.0), Variable("b", 0, 10)])
    run = Run.create(space, key, StopCriteria(max_iterations=1), seed=0)
    first = []
    run.run(
        lambda x: (
            first.append(x) or (np.zeros((len(x), 2)) if run.multi_objective else np.zeros(len(x))),
            None,
        )
    )
    assert first[0][0, 0] == 7.0


def test_nelder_mead_starts_at_start_values():
    from optlab import DesignSpace, Variable

    space = DesignSpace([Variable("a", 0, 10, start=7.0), Variable("b", 0, 10, start=2.0)])
    run = Run.create(space, "nelder_mead", StopCriteria(max_iterations=1), seed=0)
    first = []
    run.run(lambda x: (first.append(x) or np.zeros(len(x)), None))
    assert np.allclose(first[0][0], [7.0, 2.0])


@pytest.mark.parametrize("key", SCALAR)
def test_failed_evaluations_never_become_best(key):
    run = Run.create(bench_space("sphere", 2), key, StopCriteria(max_evaluations=150), seed=4)

    def evaluate(x):
        f = np.sum(x**2, axis=1)
        f[x[:, 0] < 0] = np.nan  # half the space "crashes"
        return f, None

    run.run(evaluate)
    assert np.isfinite(run.best_cost)
    assert run.best_x[0] >= 0


@pytest.mark.parametrize("key", list(ALGORITHMS))
def test_same_seed_same_run(key):
    def once():
        run = Run.create(
            bench_space("rosenbrock", 3), key, StopCriteria(max_evaluations=120), seed=11
        )
        log = []
        f = bench_eval("rosenbrock", "f")
        if run.multi_objective:
            g = f
            f = lambda x: (np.column_stack([g(x)[0], x[:, 0]]), None)  # noqa: E731
        run.run(f, on_iteration=lambda r: log.append(r["x"].copy()))
        return np.vstack(log)

    assert np.array_equal(once(), once())


def test_catalog_is_json_and_settings_are_checked():
    json.dumps(catalog())
    with pytest.raises(ValueError, match="unknown setting"):
        create("de", 2, popsize=10)
    with pytest.raises(ValueError, match="must be in"):
        create("de", 2, CR=1.5)
    with pytest.raises(ValueError, match="must be one of"):
        create("de", 2, strategy="best2")


def test_non_dominated_sort_and_crowding():
    F = np.array([[1, 4], [2, 2], [4, 1], [3, 3], [5, 5]], float)
    assert non_dominated_sort(F).tolist() == [0, 0, 0, 1, 2]
    cd = crowding_distance(F[:3])
    assert np.isinf(cd[0]) and np.isinf(cd[2]) and np.isclose(cd[1], 2.0)
