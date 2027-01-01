"""Port quantities of a gap-fed dipole agree with the solver's own input impedance."""

import pytest

from backend.postprocessor.main import _compute_port_quantities
from backend.preprocessor.builders import create_dipole, dipole_to_mesh
from backend.solver.schemas import AntennaInput, VoltageSourceInput
from backend.solver.solver import solve_multi_antenna

ONE_VOLT = {"type": "voltage", "amplitude": {"real": 1.0, "imag": 0.0}}


@pytest.mark.parametrize("frequency", [200e6, 287e6, 400e6])
def test_dipole_port_matches_solver(frequency):
    el = create_dipole(length=0.5, gap=0.001, segments=20, source=ONE_VOLT)
    mesh = dipole_to_mesh(el)
    plus = next(s.node_end for s in el.sources if s.amplitude.real > 0)
    minus = next(s.node_end for s in el.sources if s.amplitude.real < 0)
    antenna = AntennaInput(
        antenna_id="d",
        nodes=mesh.nodes,
        edges=mesh.edges,
        radii=mesh.radii,
        voltage_sources=[
            VoltageSourceInput(node_start=s.node_start, node_end=s.node_end, value=s.amplitude)
            for s in el.sources
        ],
    )
    (solution,) = solve_multi_antenna([antenna], frequency)["antenna_solutions"]

    source_currents = [
        (s.node_end, s.node_start, i)
        for s, i in zip(el.sources, solution["voltage_source_currents"])
    ]

    def port(start, end):
        return _compute_port_quantities(
            "p",
            start,
            end,
            50.0,
            solution["node_voltages"],
            mesh.edges,
            solution["branch_currents"],
            [],
            source_currents,
        )

    for quantities in (port(plus, minus), port(minus, plus)):  # either way round
        assert quantities["z_in"] == pytest.approx(solution["input_impedance"], rel=1e-6)
        assert quantities["power_in"] > 0
        assert abs(quantities["gamma"]) < 1
        assert quantities["vswr"] < 1e5


def test_feed_without_source_currents_has_the_right_sign():
    """Older clients send no source currents: the edge currents are the estimate."""
    # Node 1 drives 0.1 A into edge 1->2; node 3 takes it back through edge 4->3
    z = _compute_port_quantities(
        "p", 1, 3, 50.0, [5 + 0j, 0j, -5 + 0j, 0j], [[1, 2], [4, 3]], [0.1 + 0j, 0.1 + 0j], []
    )["z_in"]
    assert z == pytest.approx(100)


def test_port_across_an_edge_uses_that_edge():
    z = _compute_port_quantities("p", 1, 2, 50.0, [10 + 0j, 0j], [[1, 2]], [0.1 + 0j], [])["z_in"]
    assert z == pytest.approx(100)
    z = _compute_port_quantities("p", 2, 1, 50.0, [10 + 0j, 0j], [[1, 2]], [0.1 + 0j], [])["z_in"]
    assert z == pytest.approx(100)
