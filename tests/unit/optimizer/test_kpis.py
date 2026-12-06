"""KPIs against antenna theory and against the full-sphere postprocessor."""

import math

import numpy as np
import pytest

from backend.optimizer.kpis import KpiSpec, _Field, beamwidth, compute_kpis, sidelobe_level
from backend.optimizer.peec_model import build
from backend.optimizer.templates import _dipole, _mesh_all
from backend.postprocessor.compute import far_field_result
from backend.postprocessor.models import FarFieldRequest
from backend.solver.main import solve_multi_request

C0 = 299792458.0


def design(elements, extra_vars=(), ground=False):
    return _mesh_all(
        {
            "elements": elements,
            "variables": [
                {"name": "freq", "expression": "300e6"},
                {"name": "wavelength", "expression": "C_0 / freq"},
                *extra_vars,
            ],
            "ground_plane": ground,
        }
    )


@pytest.fixture(scope="module")
def half_wave():
    d = design([_dipole(0, "D", {"length": "0.48 * wavelength", "radius": "1e-4"}, True, 40)])
    b = build(d, {})
    return b.request, solve_multi_request(b.request)


def kpi(request_solution, **spec):
    req, sol = request_solution
    return compute_kpis([KpiSpec(name="k", **spec)], req, sol)["k"]


def test_half_wave_dipole_directivity_and_pattern(half_wave):
    d = kpi(half_wave, kind="directivity", theta=90, phi=0, unit="linear")
    assert d == pytest.approx(1.64, rel=0.02)  # 2.15 dBi
    assert kpi(half_wave, kind="directivity", theta=90, phi=0) == pytest.approx(2.15, abs=0.1)
    assert kpi(half_wave, kind="max_directivity", unit="linear") == pytest.approx(d, rel=0.01)
    assert kpi(half_wave, kind="front_to_back", theta=90, phi=0) == pytest.approx(0, abs=1e-6)
    # E-plane -3 dB beamwidth of a half-wave dipole: 78 deg; H-plane: omnidirectional
    assert kpi(half_wave, kind="beamwidth", theta=90, phi=0, plane="phi") == pytest.approx(
        78, abs=3
    )
    assert kpi(half_wave, kind="beamwidth", theta=90, phi=0, plane="theta") == 360.0
    # broadside on both sides of the same great circle: two equal lobes
    assert kpi(half_wave, kind="sidelobe_level", theta=90, phi=0, plane="phi") == pytest.approx(
        0, abs=0.01
    )
    assert 0.95 < kpi(half_wave, kind="efficiency") <= 1.0
    gain = kpi(half_wave, kind="gain", theta=90, phi=0, unit="linear")
    assert gain == pytest.approx(d * half_wave[1].radiation_efficiency, rel=1e-9)


def test_impedance_parts_are_consistent(half_wave):
    re = kpi(half_wave, kind="impedance", part="re")
    im = kpi(half_wave, kind="impedance", part="im")
    z = complex(re, im)
    assert 60 < re < 90  # near resonance
    g = abs((z - 50) / (z + 50))
    assert kpi(half_wave, kind="impedance", part="abs") == pytest.approx(abs(z))
    assert kpi(half_wave, kind="impedance", part="s11_db") == pytest.approx(20 * math.log10(g))
    assert kpi(half_wave, kind="impedance", part="vswr") == pytest.approx((1 + g) / (1 - g))
    assert kpi(half_wave, kind="impedance", part="vswr", z0=73) < kpi(
        half_wave, kind="impedance", part="vswr", z0=300
    )


def test_power_balance_directivity_matches_sphere_integration():
    """D = 4 pi U / (P_in - P_loss) vs. the postprocessor's integrated pattern (Yagi)."""
    from backend.optimizer.templates import yagi3

    t = yagi3()
    b = build(t["design_state"], {})
    sol = solve_multi_request(b.request)
    d_balance = compute_kpis(
        [KpiSpec(name="k", kind="directivity", theta=90, phi=0, unit="linear")], b.request, sol
    )["k"]
    f = _Field(b.request, sol)
    ff = far_field_result(
        FarFieldRequest(
            frequencies=[b.request.frequency],
            branch_currents=[list(f.currents)],
            nodes=f.nodes.tolist(),
            edges=f.edges.tolist(),
            radii=[1e-3] * len(f.edges),
            theta_points=181,
            phi_points=361,
        )
    )
    assert ff.max_direction == [90.0, 0.0]
    d_sphere = 10 ** (ff.directivity / 10)
    assert d_balance == pytest.approx(d_sphere, rel=0.015)


def test_monopole_over_ground_plane_doubles_directivity():
    from backend.optimizer.peec_model import evaluate_variables, rebuild_element

    rod = {
        "id": "rod",
        "type": "rod",
        "name": "Monopole",
        "config": {
            "start_point": [0, 0, 0],
            "end_point": [0, 0, 0.25],
            "wire_radius": 1e-4,
            "segments": 20,
        },
        "position": [0, 0, 0],
        "mesh": {"nodes": [], "edges": [], "radii": []},
        "sources": [{"type": "voltage", "amplitude": {"real": 1, "imag": 0}, "position": "base"}],
        "visible": True,
        "locked": False,
        "expressions": {"end_z": "0.24 * wavelength"},
    }
    variables = [
        {"name": "freq", "expression": "300e6"},
        {"name": "wavelength", "expression": "C_0 / freq"},
    ]
    ctx = evaluate_variables(variables)
    rod = rebuild_element(rod, {"end_z": 0.24 * ctx["wavelength"]})
    d = {"elements": [rod], "variables": variables, "ground_plane": True}
    b = build(d, {})
    sol = solve_multi_request(b.request)
    dir_ = compute_kpis([KpiSpec(name="k", kind="directivity", theta=90, phi=0)], b.request, sol)[
        "k"
    ]
    assert dir_ == pytest.approx(5.16, abs=0.15)  # 3.28: twice the dipole
    below = compute_kpis(
        [KpiSpec(name="k", kind="directivity", theta=120, phi=0, unit="linear")], b.request, sol
    )["k"]
    assert below == 0.0


def test_phase_steering_moves_the_beam():
    """4 dipoles, d = lambda/2, progressive phase alpha = -180 cos(phi0) deg -> beam at phi0."""
    els = [
        _dipole(
            k,
            f"D{k}",
            {"length": "0.47 * wavelength", "positionX": f"{k} * 0.5 * wavelength"},
            True,
            10,
            f"{k} * alpha",
        )
        for k in range(4)
    ]
    d = design(els, [{"name": "alpha", "expression": "0"}])
    for phi0 in (90.0, 60.0):
        alpha = -180 * math.cos(math.radians(phi0))
        b = build(d, {"alpha": alpha})
        sol = solve_multi_request(b.request)
        _, D, _ = _Field(b.request, sol).cut(90, 0, "theta")
        peak = int(np.argmax(D[:181]))  # upper half: phi in [0, 180]
        assert abs(peak - phi0) <= 3


def test_near_field_far_away_matches_far_field(half_wave):
    req, sol = half_wave
    lam = C0 / req.frequency
    r = 20 * lam
    e_near = kpi(half_wave, kind="near_field", point=(r, 0.0, 0.0), field="E")
    f = _Field(req, sol)
    U = f.intensity(np.radians([90.0]), np.radians([0.0]))[0, 0]
    e_far = math.sqrt(2 * 376.730313668 * U) / r
    assert e_near == pytest.approx(e_far, rel=0.03)
    h = kpi(half_wave, kind="near_field", point=(r, 0.0, 0.0), field="H")
    assert e_near / h == pytest.approx(376.73, rel=0.03)


def test_beamwidth_and_sidelobes_on_synthetic_cuts():
    psi = np.radians(np.arange(360.0))
    main = np.cos(psi) ** 2  # lobes at 0 and 180
    assert beamwidth(main, 0) == pytest.approx(90, abs=1)
    assert sidelobe_level(main, 10) == pytest.approx(0, abs=1e-9)
    two = np.where(np.abs(np.degrees(psi) - 180) < 90, 0.1, 1.0) * np.cos(psi) ** 2
    assert sidelobe_level(two, 0) == pytest.approx(-10, abs=0.01)
    assert sidelobe_level(two, 180) == pytest.approx(10, abs=0.01)  # weaker lobe at the direction
    assert (
        sidelobe_level(np.ones(360) * 0 + np.exp(-((np.arange(360) - 50) ** 2) / 200), 50) == -100.0
    )


def test_unknown_fed_element_is_an_error(half_wave):
    with pytest.raises(ValueError, match="no fed element"):
        kpi(half_wave, kind="impedance", element="nope")


def test_kpi_spec_validation():
    with pytest.raises(ValueError):
        KpiSpec(name="1bad", kind="efficiency")
    with pytest.raises(ValueError, match="point"):
        KpiSpec(name="E", kind="near_field")
