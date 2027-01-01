"""Warning when wire segments are longer than a tenth of the wavelength."""

import pytest

from backend.preprocessor.builders import create_dipole, dipole_to_mesh
from backend.solver.schemas import AntennaInput, VoltageSourceInput
from backend.solver.solver import coarse_mesh_warnings, solve_multi_antenna

ONE_VOLT = {"type": "voltage", "amplitude": {"real": 1.0, "imag": 0.0}}


def _dipole(segments=20, antenna_id="d1") -> AntennaInput:
    el = create_dipole(length=0.5, gap=0.001, segments=segments, source=ONE_VOLT)
    mesh = dipole_to_mesh(el)
    return AntennaInput(
        antenna_id=antenna_id,
        nodes=mesh.nodes,
        edges=mesh.edges,
        radii=mesh.radii,
        voltage_sources=[
            VoltageSourceInput(node_start=s.node_start, node_end=s.node_end, value=s.amplitude)
            for s in el.sources
        ],
    )


@pytest.mark.parametrize("frequency, warns", [(300e6, False), (1.19e9, False), (1.21e9, True)])
def test_limit_is_a_tenth_of_the_wavelength(frequency, warns):
    # 0.5 m / 20 segments = 25 mm = lambda/10 at 1.2 GHz
    assert bool(coarse_mesh_warnings([_dipole()], frequency)) is warns


def test_names_only_the_coarse_antenna():
    (warning,) = coarse_mesh_warnings([_dipole(40, "fine"), _dipole(10, "coarse")], 1e9)
    assert warning.startswith("coarse: ")


def test_reaches_the_response_with_the_same_text_at_every_frequency():
    low, high = (solve_multi_antenna([_dipole()], f)["warnings"] for f in (4e9, 8e9))
    assert len(low) == 1
    assert low == high


def test_ground_and_appended_nodes_are_ignored():
    antenna = _dipole()
    antenna.edges = [*antenna.edges, [0, 1], [-1, 2]]
    assert coarse_mesh_warnings([antenna], 300e6) == []
