"""Stopping criteria and exact resumption from a saved state."""

import json

import numpy as np
import pytest
from conftest import bench_eval, bench_space

from optlab import ALGORITHMS, Run, StopCriteria, diameter_percent


def zdt_or_scalar(run, bench="rosenbrock"):
    f = bench_eval(bench)
    if run.multi_objective:
        return lambda x: (np.column_stack([f(x)[0], np.abs(x[:, 0])]), None)
    return f


@pytest.mark.parametrize("key", list(ALGORITHMS))
def test_resume_from_json_state_is_bit_identical(key):
    """Run 12 iterations in one go vs. 5 + save/load through JSON + 7."""
    stop = StopCriteria(max_iterations=12)
    full = Run.create(bench_space("rosenbrock", 3), key, stop, seed=5)
    full_log = []
    full.run(zdt_or_scalar(full), on_iteration=lambda r: full_log.append(r["x"]))

    part = Run.create(bench_space("rosenbrock", 3), key, StopCriteria(max_iterations=5), seed=5)
    log = []
    part.run(zdt_or_scalar(part), on_iteration=lambda r: log.append(r["x"]))
    state = json.loads(json.dumps(part.state_dict()))
    state["stop"]["max_iterations"] = 12
    resumed = Run.from_state(state)
    resumed.run(zdt_or_scalar(resumed), on_iteration=lambda r: log.append(r["x"]))

    assert len(log) == len(full_log)
    for a, b in zip(log, full_log):
        assert np.array_equal(a, b)
    assert resumed.n_eval == full.n_eval
    if not full.multi_objective:
        assert resumed.best_cost == full.best_cost


def test_chunk_budget_pauses_and_resumes():
    import time

    run = Run.create(bench_space("sphere", 2), "de", StopCriteria(max_iterations=6), seed=0)

    def slow(x):
        time.sleep(0.02)
        return bench_eval("sphere")(x)

    assert run.run(slow, budget_seconds=0.05) is None  # paused, not finished
    assert 1 <= run.iteration < 6
    run2 = Run.from_state(json.loads(json.dumps(run.state_dict())))
    assert run2.run(slow) == "iteration limit reached"
    assert run2.iteration == 6


def test_stop_criteria():
    sp = bench_space("sphere", 2)
    ev = bench_eval("sphere")
    r = Run.create(sp, "de", StopCriteria(max_evaluations=40), {"population": 15})
    assert r.run(ev) == "evaluation budget used" and r.n_eval == 45  # whole generations

    r = Run.create(sp, "de", StopCriteria(target_cost=1e-2), seed=1)
    assert r.run(ev) == "target cost reached" and r.best_cost <= 1e-2

    r = Run.create(sp, "de", StopCriteria(max_seconds=0.0))
    assert r.run(ev) == "time limit reached"

    flat = lambda x: (np.ones(len(x)), None)  # noqa: E731
    r = Run.create(sp, "de", StopCriteria(stagnation_iterations=4))
    assert r.run(flat) == "no improvement in 4 iterations" and r.iteration == 5

    r = Run.create(sp, "pso", StopCriteria(max_evaluations=5000, min_diversity=1.0), seed=2)
    assert r.run(ev) == "population collapsed"
    assert diameter_percent(r.optimizer.population()) < 1.0

    r = Run.create(
        sp, "nelder_mead", StopCriteria(max_evaluations=5000), {"xtol": 1e-4, "ftol": 1e-8}
    )
    assert r.run(ev) == "simplex converged"

    with pytest.raises(ValueError, match="at least one"):
        StopCriteria()


def test_on_iteration_false_stops():
    r = Run.create(bench_space("sphere", 2), "de", StopCriteria(max_iterations=50))
    assert r.run(bench_eval("sphere"), on_iteration=lambda rec: rec["iteration"] < 3) == "stopped"
    assert r.iteration == 3


def test_record_contents():
    r = Run.create(
        bench_space("sphere", 2), "de", StopCriteria(max_iterations=2), {"population": 6}
    )
    recs = []
    r.run(bench_eval("sphere"), on_iteration=recs.append)
    assert recs[1]["ids"] == list(range(6, 12))
    assert recs[1]["x"].shape == (6, 2)
    assert recs[1]["extra"][0].keys() == {"f"}
    assert recs[1]["best_cost"] == min(np.min(recs[0]["f"]), np.min(recs[1]["f"]))
    assert 0 < recs[0]["diversity"] <= 100
