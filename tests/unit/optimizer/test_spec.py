"""Optimization spec validation, the evaluator, and the templates' suggested setups."""

import json
import math

import numpy as np
import pytest

from backend.optimizer.spec import Evaluator, OptimizationSpec
from backend.optimizer.templates import TEMPLATES, template_list


def bench_spec(**over):
    spec = {
        "problem": {"kind": "benchmark", "function": "rosenbrock", "dim": 2},
        "variables": [
            {"name": "x1", "lower": -2, "upper": 2, "start": -1.2},
            {"name": "x2", "lower": -2, "upper": 2},
        ],
        "cost": [{"kpi": "f", "transform": "minimize"}],
        "optimizer": {"algorithm": "de", "settings": {"strategy": "best1"}, "seed": 3},
        "stop": {"max_evaluations": 1500},
    }
    spec.update(over)
    return OptimizationSpec.model_validate(spec)


def template_spec(key):
    t = TEMPLATES[key]()
    s = t["suggested"]
    return t, OptimizationSpec.model_validate(
        {
            "problem": {
                "kind": "peec",
                "design": t["design_state"],
                "kpis": s["kpis"],
                "frequency": s["frequency"],
            },
            "variables": s["variables"],
            "cost": s["cost"],
            "optimizer": s["optimizer"],
            "stop": s["stop"],
        }
    )


def test_benchmark_run_end_to_end():
    spec = bench_spec()
    ev = Evaluator(spec)
    run = spec.new_run()
    assert run.run(ev) == "evaluation budget used"
    assert run.best_cost < 1e-3


def test_spec_rejects_unknown_names_and_bad_settings():
    with pytest.raises(ValueError, match="unknown variable"):
        bench_spec(variables=[{"name": "y", "lower": 0, "upper": 1}])
    with pytest.raises(ValueError, match="unknown KPI"):
        bench_spec(cost=[{"kpi": "g"}])
    with pytest.raises(ValueError, match="unknown algorithm"):
        bench_spec(optimizer={"algorithm": "simplex2"})
    with pytest.raises(ValueError, match="must be in"):
        bench_spec(optimizer={"algorithm": "de", "settings": {"CR": 2}})
    with pytest.raises(ValueError, match="lower bound"):
        bench_spec(variables=[{"name": "x1", "lower": 1, "upper": 0}])
    with pytest.raises(ValueError, match="evaluation budget"):
        bench_spec(stop={"max_evaluations": None, "max_iterations": 3})
    with pytest.raises(ValueError):
        bench_spec(stop={"max_evaluations": 10**6})


def test_multi_objective_evaluator_returns_term_vector():
    spec = bench_spec(
        problem={"kind": "benchmark", "function": "zdt1", "dim": 3},
        variables=[{"name": f"x{i}", "lower": 0, "upper": 1} for i in (1, 2, 3)],
        cost=[{"kpi": "f1"}, {"kpi": "f2", "weight": 2}],
        optimizer={"algorithm": "nsga2", "settings": {"population": 8}},
        stop={"max_evaluations": 16},
    )
    F, extra = Evaluator(spec)(np.array([[0.25, 0, 0]]))
    assert F.shape == (1, 2)
    assert F[0].tolist() == pytest.approx([0.25, 2 * 0.5])
    assert extra[0]["kpis"] == {"f1": 0.25, "f2": 0.5}


def test_failed_design_gets_infinite_cost_and_message():
    _, spec = template_spec("yagi3")
    ev = Evaluator(spec)
    r = ev.one({"L_d": -1.0})  # negative length
    assert r["cost"] == math.inf and r["kpis"] == {}
    assert "Driven" in r["error"] and "greater than 0" in r["error"]


@pytest.mark.parametrize("key", list(TEMPLATES))
def test_template_nominal_design_evaluates(key):
    t, spec = template_spec(key)
    r = Evaluator(spec).one({})
    assert r["error"] is None
    assert all(math.isfinite(v) for v in r["kpis"].values())
    assert math.isfinite(r["cost"])
    json.dumps(t["design_state"])  # a project can store it as is
    assert {e["id"] for e in t["design_state"]["elements"]} >= {"element_0", "element_1"}


def test_template_list():
    keys = [t["key"] for t in template_list()]
    assert keys == ["yagi3", "array_steering", "array_nonuniform"]


def test_yagi_short_sampling_run_varies_the_design():
    _, spec = template_spec("yagi3")
    spec.optimizer.algorithm, spec.optimizer.settings = "sampling", {"batch": 4}
    spec.stop.max_evaluations, spec.stop.stagnation_iterations = 4, None
    ev = Evaluator(spec)
    seen = []
    run = spec.new_run()
    run.run(ev, on_iteration=lambda rec: seen.extend(rec["extra"]))
    assert len(seen) == 4
    d = [e["kpis"]["D_front"] for e in seen]
    assert len(set(np.round(d, 6))) == 4  # four different designs
    assert seen[0]["values"]["L_r"] == 0.5  # start values in the first design
