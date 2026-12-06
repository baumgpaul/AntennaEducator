"""Design space mapping and cost transforms at their defining points."""

import math

import numpy as np
import pytest

from optlab import CostFunction, DesignSpace, Term, Variable, latin_hypercube, reflect, transform


def test_space_round_trip_and_fixed_values():
    s = DesignSpace(
        [Variable("a", -1, 3), Variable("b", 0, 1, fixed=True, start=0.25), Variable("c", 10, 20)]
    )
    assert s.dim == 2 and s.free_names == ["a", "c"]
    x = s.to_physical([[0, 0], [1, 1], [0.5, 0.25]])
    assert x.tolist() == [[-1, 0.25, 10], [3, 0.25, 20], [1, 0.25, 12.5]]
    assert np.allclose(s.to_unit(x), [[0, 0], [1, 1], [0.5, 0.25]])


def test_partial_start_values():
    s = DesignSpace([Variable("a", 0, 10, start=2.5), Variable("b", 0, 1)])
    rng = np.random.default_rng(0)
    u = s.start_unit(rng)
    assert u[0] == 0.25 and 0 <= u[1] <= 1
    pop = s.initial_population(8, rng, "lhs")
    assert pop[0, 0] == 0.25


@pytest.mark.parametrize(
    "kw, msg",
    [
        (dict(name="a", lower=1, upper=1), "below"),
        (dict(name="a", lower=0, upper=1, start=2), "outside"),
        (dict(name="a", lower=0, upper=1, fixed=True), "needs a value"),
        (dict(name="", lower=0, upper=1), "empty"),
    ],
)
def test_variable_validation(kw, msg):
    with pytest.raises(ValueError, match=msg):
        Variable(**kw)


def test_reflect_and_lhs():
    assert np.allclose(reflect(np.array([-0.2, 1.3, 2.4, 0.5])), [0.2, 0.7, 0.4, 0.5])
    u = latin_hypercube(10, 3, np.random.default_rng(1))
    for j in range(3):
        assert sorted(np.floor(u[:, j] * 10).astype(int).tolist()) == list(range(10))


def test_sigmoid_defining_points():
    assert math.isclose(transform("sigmoid", 8.0, {"x10": 8, "x90": 12}), 0.1)
    assert math.isclose(transform("sigmoid", 12.0, {"x10": 8, "x90": 12}), 0.9)
    assert math.isclose(transform("sigmoid", 10.0, {"x10": 8, "x90": 12}), 0.5)
    # x10 > x90: larger is better
    assert math.isclose(transform("sigmoid", 12.0, {"x10": 12, "x90": 8}), 0.1)
    assert transform("sigmoid", 1e6, {"x10": 0, "x90": 1}) == pytest.approx(1.0)
    assert transform("sigmoid", -1e6, {"x10": 0, "x90": 1}) == 0.0


def test_band_window_target():
    p = {"lo10": 30, "lo90": 35, "hi90": 50, "hi10": 55}
    assert transform("band", 42.5, p) < 0.01  # inside: ~0
    assert transform("band", 0, p) > 0.99 and transform("band", 100, p) > 0.99
    assert math.isclose(transform("band", 30, p), 0.9, abs_tol=1e-3)  # 10 % "inside" at lo10
    w = {"lower": -10, "upper": 10}
    assert (
        transform("window", 0, w) == 0
        and transform("window", 15, w) == 5
        and transform("window", -12, w) == 2
    )
    assert transform("window", 1e9, {"lower": 40}) == 0
    assert transform("target", 47, {"target": 50}) == 3
    assert transform("target", 47, {"target": 50, "power": 2}) == 9
    assert transform("maximize", 3, {}) == -3


def test_cost_function_sum_and_missing_kpi():
    cf = CostFunction(
        [
            Term("D_front_dBi", "maximize", 30),
            Term("Z_re", "window", 2, {"lower": 40, "upper": 60}),
            Term("Z_im", "target", 1, {"target": 0}),
        ]
    )
    kpis = {"D_front_dBi": 7.0, "Z_re": 30.0, "Z_im": -5.0}
    assert cf.contributions(kpis) == [-210.0, 20.0, 5.0]
    assert cf(kpis) == -185.0
    assert cf({"D_front_dBi": 7.0, "Z_re": 30.0}) == math.inf
    assert cf({**kpis, "Z_im": math.nan}) == math.inf
    assert CostFunction.from_dict(cf.to_dict()) == cf
    assert cf.kpis == ["D_front_dBi", "Z_im", "Z_re"]


@pytest.mark.parametrize(
    "term, msg",
    [
        (dict(kpi="a", transform="foo"), "unknown"),
        (dict(kpi="a", transform="sigmoid", params={"x10": 1}), "missing"),
        (dict(kpi="a", transform="window", params={}), "lower or an upper"),
        (
            dict(kpi="a", transform="band", params={"lo10": 5, "lo90": 4, "hi90": 6, "hi10": 7}),
            "lo10 <",
        ),
        (dict(kpi="a", weight=-1), "weight"),
    ],
)
def test_term_validation(term, msg):
    with pytest.raises(ValueError, match=msg):
        Term(**term)
