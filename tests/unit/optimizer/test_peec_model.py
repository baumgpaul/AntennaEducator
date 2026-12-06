"""Server-side rebuild of a PEEC design = what the designer does (shared fixture)."""

import copy
import json
import math
from pathlib import Path

import pytest

from backend.optimizer import peec_model
from backend.optimizer.peec_model import (
    DesignError,
    apply_source_expressions,
    build,
    evaluate_variables,
    rebuild_element,
)
from backend.preprocessor.schemas import DipoleRequest, LoopRequest, RodRequest

FIXTURE = json.loads(
    (Path(__file__).parents[2] / "fixtures" / "optimizer_remesh_parity.json").read_text()
)
MODELS = {"dipole": DipoleRequest, "loop": LoopRequest, "rod": RodRequest}


@pytest.mark.parametrize("case", FIXTURE["cases"], ids=lambda c: c["name"])
def test_rebuild_sends_the_designers_request(case, monkeypatch):
    captured = {}
    for kind in ("dipole", "loop", "rod"):
        real = getattr(peec_model, f"build_{kind}")

        def spy(req, _real=real, _kind=kind):
            captured[_kind] = req
            return _real(req)

        monkeypatch.setattr(peec_model, f"build_{kind}", spy)
    el = rebuild_element(case["element"], case["resolved"])
    assert list(captured) == [case["kind"]]
    expected = MODELS[case["kind"]].model_validate(case["payload"])
    assert captured[case["kind"]] == expected
    assert el["position"] == (case["position"] or case["element"]["position"])
    assert el["mesh"]["nodes"] and el["mesh"]["edges"]
    # the stored element is not modified
    assert case["element"]["mesh"]["nodes"] == []


def test_rod_rebuild_follows_end_point():
    case = FIXTURE["cases"][3]
    el = rebuild_element(case["element"], case["resolved"])
    assert el["mesh"]["nodes"][-1] == pytest.approx([0.25, 0, 0])


def test_variables_override_and_order():
    variables = [
        {"name": "freq", "expression": "300e6"},
        {"name": "wavelength", "expression": "C_0 / freq"},
        {"name": "L", "expression": "wavelength / 2"},
        {"name": "bad", "expression": "nope + 1"},
    ]
    ctx = evaluate_variables(variables, {"freq": 150e6})
    assert ctx["wavelength"] == pytest.approx(299792458 / 150e6)
    assert ctx["L"] == pytest.approx(299792458 / 300e6)
    assert "bad" not in ctx  # skipped like in the designer


def test_source_expressions_keep_balanced_pair():
    el = {
        "sources": [
            {"type": "voltage", "amplitude": {"real": 1, "imag": 0}},
            {"type": "voltage", "amplitude": {"real": -1, "imag": 0}},
        ]
    }
    apply_source_expressions(el, {"sourceAmplitude": 2, "sourcePhase": -90})
    a0, a1 = (complex(s["amplitude"]["real"], s["amplitude"]["imag"]) for s in el["sources"])
    assert a0 == pytest.approx(-2j) and a1 == pytest.approx(2j)


def _dipole_design(length_expr="wavelength / 2", phase=None):
    from backend.optimizer.templates import _dipole, _mesh_all

    exprs = {"length": length_expr}
    el = _dipole(0, "D", exprs, True, 20, phase_expr=phase or "")
    return _mesh_all(
        {
            "elements": [el],
            "variables": [
                {"name": "freq", "expression": "300e6"},
                {"name": "wavelength", "expression": "C_0 / freq"},
            ],
            "ground_plane": False,
        }
    )


def test_build_uses_overrides_and_frequency():
    design = _dipole_design()
    b = build(design, {"freq": 150e6})
    assert b.request.frequency == pytest.approx(150e6)
    z = [n[2] for n in b.request.antennas[0].nodes]
    assert max(z) - min(z) == pytest.approx(299792458 / 150e6 / 2, abs=1.1e-3)  # minus the gap
    # the design itself stays untouched
    z0 = [n[2] for n in design["elements"][0]["mesh"]["nodes"]]
    assert max(z0) - min(z0) == pytest.approx(299792458 / 300e6 / 2, abs=1.1e-3)


def test_build_errors_are_design_errors():
    design = _dipole_design()
    with pytest.raises(DesignError, match="Frequency must be positive"):
        build(design, {}, frequency="-1")
    with pytest.raises(DesignError, match="cannot be evaluated"):
        build(design, {}, frequency="nope")
    with pytest.raises(DesignError, match=r"^D: length: Input should be greater than 0"):
        build(design, {"freq": -1.0})  # negative wavelength
    bad = copy.deepcopy(design)
    bad["elements"][0]["expressions"]["length"] = "-1"
    with pytest.raises(DesignError):
        build(bad, {})
    hidden = copy.deepcopy(design)
    hidden["elements"][0]["visible"] = False
    with pytest.raises(DesignError, match="no visible"):
        build(hidden, {})


def test_phase_expression_reaches_the_solver_request():
    design = _dipole_design(phase="30")
    b = build(design, {})
    v = [complex(s.value) for s in b.request.antennas[0].voltage_sources]
    assert math.degrees(math.atan2(v[0].imag, v[0].real)) == pytest.approx(30)
    assert v[1] == pytest.approx(-v[0])
