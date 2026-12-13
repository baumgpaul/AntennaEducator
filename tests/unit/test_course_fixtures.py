"""Course fixtures (courses/antenna_theory_peec) are complete and still physical."""

import importlib.util
import json
from pathlib import Path

import pytest

from backend.solver.schemas import AntennaInput, SolverConfiguration, VoltageSourceInput
from backend.solver.solver import solve_multi_antenna

REPO = Path(__file__).resolve().parents[2]
COURSE = REPO / "courses" / "antenna_theory_peec"
FILES = (
    "design_state.json",
    "simulation_results.json",
    "simulation_config.json",
    "documentation.md",
)
MODULES = json.loads((COURSE / "course_metadata.json").read_text(encoding="utf-8"))["modules"]


def _load(module: str, name: str):
    return json.loads((COURSE / module / name).read_text(encoding="utf-8"))


def _seeder_dirs() -> list[str]:
    spec = importlib.util.spec_from_file_location(
        "seed_courses", REPO / "dev_tools" / "seed_courses.py"
    )
    seeder = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(seeder)
    return [m["dir"] for m in seeder.MODULES]


def test_every_module_is_complete_and_seeded():
    assert _seeder_dirs() == MODULES
    for module in MODULES:
        for name in FILES:
            assert (COURSE / module / name).is_file(), f"{module}/{name}"


@pytest.mark.parametrize("module", MODULES)
def test_results_match_the_design(module):
    elements = _load(module, "design_state.json")["elements"]
    sweep = _load(module, "simulation_results.json")["frequencySweep"]
    assert sweep["isComplete"] and len(sweep["results"]) == len(sweep["frequencies"])
    for result in sweep["results"]:
        solutions = result["antenna_solutions"]
        assert [s["antenna_id"] for s in solutions] == [e["id"] for e in elements]
        for element, solution in zip(elements, solutions):
            assert len(solution["branch_currents"]) == len(element["mesh"]["edges"])


def test_monopole_stands_on_the_ground_plane():
    design = _load("08_monopole_ground_plane", "design_state.json")
    assert design["ground_plane"] is True
    (rod,) = design["elements"]
    assert min(z for _, _, z in rod["mesh"]["nodes"]) == 0.0
    assert [(s["node_start"], s["node_end"]) for s in rod["sources"]] == [(0, 1)]


def test_yagi_has_one_fed_element():
    elements = _load("09_yagi_uda", "design_state.json")["elements"]
    assert [bool(e["sources"]) for e in elements] == [
        False,
        True,
        False,
    ]  # reflector, driven, director


def test_monopole_fixture_matches_the_solver():
    """Regenerate the fixtures (dev_tools/generate_course_fixtures.py) if the physics changes."""
    (rod,) = _load("08_monopole_ground_plane", "design_state.json")["elements"]
    stored = next(
        r
        for r in _load("08_monopole_ground_plane", "simulation_results.json")["frequencySweep"][
            "results"
        ]
        if r["frequency"] == 300e6
    )["antenna_solutions"][0]["input_impedance"]
    antenna = AntennaInput(
        antenna_id=rod["id"],
        nodes=rod["mesh"]["nodes"],
        edges=rod["mesh"]["edges"],
        radii=rod["mesh"]["radii"],
        voltage_sources=[VoltageSourceInput(node_start=0, node_end=1, value=1.0)],
    )
    result = solve_multi_antenna([antenna], 300e6, SolverConfiguration(ground_plane=True))
    z = complex(result["antenna_solutions"][0]["input_impedance"])
    assert z == pytest.approx(complex(stored["real"], stored["imag"]), rel=1e-6)
    assert 30 < z.real < 50  # ~ half of the dipole's 73 Ohm near resonance


def _solve_six_element_yagi(frequency: float):
    """Solve the 09b design from its fixture; return (Z_in, directivity dBi, phi_max deg)."""
    import numpy as np

    from backend.postprocessor.field import compute_directivity_from_pattern, compute_far_field

    elements = _load("09b_yagi_uda_six_element", "design_state.json")["elements"]
    antennas = [
        AntennaInput(
            antenna_id=e["id"],
            nodes=e["mesh"]["nodes"],
            edges=e["mesh"]["edges"],
            radii=e["mesh"]["radii"],
            voltage_sources=[
                VoltageSourceInput(
                    node_start=s["node_start"], node_end=s["node_end"], value=s["amplitude"]
                )
                for s in e["sources"]
            ],
        )
        for e in elements
    ]
    result = solve_multi_antenna(antennas, frequency, SolverConfiguration())
    solutions = result["antenna_solutions"]

    # One far field for all wires: shift each element's (1-based) edges by the nodes before it
    nodes, edges, currents, offset = [], [], [], 0
    for antenna, solution in zip(antennas, solutions):
        nodes += antenna.nodes
        edges += [[a + offset, b + offset] for a, b in antenna.edges]
        currents += [complex(c) for c in solution["branch_currents"]]
        offset += len(antenna.nodes)
    theta = np.linspace(0, np.pi, 19)
    phi = np.linspace(0, 2 * np.pi, 37)
    E, _ = compute_far_field(
        np.array([frequency]), np.array([currents]), np.array(nodes), np.array(edges), theta, phi
    )
    _, d_dbi, _, (i_max, j_max) = compute_directivity_from_pattern(
        E[0, :, :, 0], E[0, :, :, 1], theta, phi
    )
    z = complex(solutions[1]["input_impedance"])
    return z, d_dbi, np.degrees(theta[i_max]), np.degrees(phi[j_max]) % 360


def test_six_element_yagi_has_one_fed_element():
    elements = _load("09b_yagi_uda_six_element", "design_state.json")["elements"]
    assert [bool(e["sources"]) for e in elements] == [False, True, False, False, False, False]


def test_six_element_yagi_matches_the_optimised_design():
    """Optimised at 300 MHz: ~50 Ω, 12.7 dBi towards the directors (+x)."""
    z, d_dbi, theta_max, phi_max = _solve_six_element_yagi(300e6)
    assert abs(z - complex(49.7, -1.6)) < 2.0
    assert d_dbi == pytest.approx(12.7, abs=0.2)
    assert (theta_max, phi_max) == (90.0, 0.0)  # +x, towards the directors

    stored = next(
        r
        for r in _load("09b_yagi_uda_six_element", "simulation_results.json")["frequencySweep"][
            "results"
        ]
        if r["frequency"] == 300e6
    )["antenna_solutions"][1]["input_impedance"]
    assert z == pytest.approx(complex(stored["real"], stored["imag"]), rel=1e-6)
