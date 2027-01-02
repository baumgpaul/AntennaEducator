"""
PEEC frequency domain solver.

Main orchestration module that assembles and solves the complete PEEC system
across multiple frequencies. This is the primary interface to the PEEC solver.

Workflow:
    1. Build edge geometries from mesh
    2. Assemble physical matrices (R, L, P)
    3. Build topology (incidence matrices)
    4. For each frequency:
        - Assemble impedance matrix Z(ω)
        - Assemble system matrix and source vector
        - Solve for currents and voltages
        - Compute input impedance and other metrics
    5. Return frequency sweep results

References:
    - Reference PEEC implementation: solvePEEC_harmonic
    - Ruehli, A.E., "Partial Element Equivalent Circuit (PEEC) Models"

Author: PEEC Solver Development
"""

import logging
import time
from dataclasses import dataclass
from typing import Dict, List, Optional, Tuple

import numpy as np

from backend.common.constants import C_0, EPSILON_0, MU_0
from backend.solver.geometry import build_edge_geometries
from backend.solver.ground_plane import (
    check_above_plane,
    image_inductance,
    image_potential,
    lift_feed_nodes,
)
from backend.solver.inductance import assemble_inductance_matrix
from backend.solver.potential_nodal import (
    assemble_nodal_potential_matrix_with_cap_elem,
    build_cell_pieces,
    junction_nodes,
)
from backend.solver.resistance import assemble_resistance_matrix, compute_internal_impedance
from backend.solver.system import (
    CurrentSource,
    Load,
    VoltageSource,
    assemble_impedance_matrix,
    assemble_source_vector,
    assemble_system_matrix,
    build_appended_incidence_matrix,
    build_incidence_matrix,
    compute_node_voltages,
    solve_peec_system,
)

logger = logging.getLogger(__name__)


def _retard(static: np.ndarray, dist: np.ndarray, first_order, beta: float) -> np.ndarray:
    """static·exp(-jkR) with the first-order term replaced by its exact value."""
    bD = beta * dist
    return static * (np.exp(-1j * bD) + 1j * bD) - 1j * beta * first_order


GROUND_FEED_WARNING = (
    "{antenna}: fed against ground (node 0). The model has no ground plane, so "
    "this puts a net charge on the wire and the resistance is not physical (it "
    "can even be negative). Feed across a gap between two wire nodes instead."
)


def ground_feed_warnings(antennas) -> List[str]:
    """Antennas whose ground-referenced sources do not cancel.

    Ground (node 0) is a reference at infinity, not a ground plane. A balanced
    gap feed (+V and -V, or +I and -I, against ground) injects no net charge
    and is fine; anything else charges the wire as a whole.
    """
    warnings = []
    for antenna in antennas:
        net = 0j
        scale = 0.0
        for vs in antenna.voltage_sources:
            if (vs.node_start == 0) != (vs.node_end == 0):
                net += vs.value if vs.node_start == 0 else -vs.value
                scale = max(scale, abs(vs.value))
        for cs in antenna.current_sources:
            if cs.node_end is None and cs.node != 0:
                net += cs.value
                scale = max(scale, abs(cs.value))
        if scale > 0 and abs(net) > 1e-9 * scale:
            warnings.append(GROUND_FEED_WARNING.format(antenna=antenna.antenna_id))
    return warnings


COARSE_MESH_WARNING = (
    "{antenna}: the wire segments are longer than a tenth of the wavelength at this "
    "frequency (in a sweep: at its upper end), so the result may be inaccurate. "
    "Use more segments or a lower frequency."
)


def coarse_mesh_warnings(antennas, frequency: float) -> List[str]:
    """Antennas with a segment longer than lambda/10 (same rule as the app's Validate).

    The text carries no numbers, so a sweep shows it once and not per frequency.
    """
    max_length = C_0 / frequency / 10
    warnings = []
    for antenna in antennas:
        nodes = np.asarray(antenna.nodes, dtype=float).reshape(-1, 3)
        # Edges to node 0 (ground) or to appended nodes (< 0) have no length
        edges = [e for e in antenna.edges if e[0] > 0 and e[1] > 0]
        if not edges:
            continue
        ends = np.asarray(edges, dtype=int) - 1
        lengths = np.linalg.norm(nodes[ends[:, 1]] - nodes[ends[:, 0]], axis=1)
        if lengths.max() > max_length * (1 + 1e-6):
            warnings.append(COARSE_MESH_WARNING.format(antenna=antenna.antenna_id))
    return warnings


def _balanced_voltage_partner(voltage_sources) -> Optional[int]:
    """Index of the source that forms a balanced feed with ``voltage_sources[0]``.

    The preprocessor feeds gap dipoles with two sources from ground, +V on one
    gap node and -V on the other. The port voltage is then the difference
    (2V), not the first source alone — using V alone reported half the
    impedance (issue #70).
    """
    if len(voltage_sources) < 2:
        return None
    first = voltage_sources[0]
    if first.node_start != 0:
        return None
    for k, vs in enumerate(voltage_sources[1:], start=1):
        if (
            vs.node_start == 0
            and vs.node_end != first.node_end
            and abs(vs.value + first.value) <= 1e-9 * max(abs(first.value), 1e-30)
        ):
            return k
    return None


def gap_feed_sources(
    voltage_sources: List[VoltageSource],
    groups: Optional[List[int]] = None,
    exclude_nodes: Optional[set] = None,
) -> Tuple[List[VoltageSource], List[Tuple[int, float]]]:
    """Replace balanced grounded pairs by one source across the gap.

    A pair is two sources from ground (node 0) to two different nodes with
    opposite values, in the same group (antenna). It becomes one source from the
    (-) node to the (+) node with the difference as value (the port voltage) and
    the series elements of both added (they are in series through ground).

    `exclude_nodes`: feed nodes on a ground plane. Node 0 is the plane there, so a
    source to such a node is a real (monopole) feed and is never paired.

    Returns the sources to solve with and, per original source, (index of the
    solve source, sign of its current): the pair's sources carry +I and -I.
    """
    groups = groups if groups is not None else [0] * len(voltage_sources)
    excluded = exclude_nodes or set()

    def grounded(vs):
        return vs.node_start == 0 and vs.node_end > 0 and vs.node_end not in excluded

    partner = {}
    for k, vs in enumerate(voltage_sources):
        if k in partner or not grounded(vs):
            continue
        for m in range(k + 1, len(voltage_sources)):
            w = voltage_sources[m]
            if (
                m not in partner
                and groups[m] == groups[k]
                and grounded(w)
                and w.node_end != vs.node_end
                and abs(w.value + vs.value) <= 1e-9 * max(abs(vs.value), 1e-30)
            ):
                partner[k], partner[m] = m, k
                break

    solve_sources: List[VoltageSource] = []
    mapping: List[Tuple[int, float]] = [(0, 1.0)] * len(voltage_sources)
    for k, vs in enumerate(voltage_sources):
        if k in partner and partner[k] < k:
            continue  # second source of a pair: merged into the first
        if k in partner:
            w = voltage_sources[partner[k]]
            mapping[k] = (len(solve_sources), 1.0)
            mapping[partner[k]] = (len(solve_sources), -1.0)
            solve_sources.append(
                VoltageSource(
                    node_start=w.node_end,
                    node_end=vs.node_end,
                    value=vs.value - w.value,
                    R=vs.R + w.R,
                    L=vs.L + w.L,
                    C_inv=vs.C_inv + w.C_inv,
                )
            )
        else:
            mapping[k] = (len(solve_sources), 1.0)
            solve_sources.append(vs)
    return solve_sources, mapping


def _balanced_current_partner(current_sources) -> Optional[int]:
    """Index of the single-terminal source injecting -I next to ``current_sources[0]``."""
    if len(current_sources) < 2 or current_sources[0].node_end is not None:
        return None
    first = current_sources[0]
    for k, cs in enumerate(current_sources[1:], start=1):
        if (
            cs.node_end is None
            and cs.node != first.node
            and abs(cs.value + first.value) <= 1e-9 * max(abs(first.value), 1e-30)
        ):
            return k
    return None


@dataclass
class SolverConfiguration:
    """Solver configuration parameters.

    Attributes:
        gauss_order: Gauss quadrature order for integration (2, 4, 6, 8, 10)
        include_skin_effect: Whether to include AC resistance skin effect
        resistivity: Material resistivity [Ω·m] (default: copper)
        permeability: Relative permeability (default: 1.0 for non-magnetic)
    """

    gauss_order: int = 6
    include_skin_effect: bool = True
    resistivity: float = 1.68e-8  # Copper
    permeability: float = 1.0
    ground_plane: bool = False  # PEC plane at z = 0 (image theory, ground_plane.py)


@dataclass
class FrequencyPoint:
    """Solution at a single frequency.

    Attributes:
        frequency: Frequency [Hz]
        omega: Angular frequency [rad/s]
        branch_currents: Branch currents [A], shape (n_branches,)
        node_voltages: Node voltages [V], shape (n_nodes,)
        appended_voltages: Appended node voltages [V], shape (n_appended,)
        input_impedance: Input impedance [Ω] (V_source / I_source)
        input_current: Current at voltage source terminal [A]
        power_dissipated: Total power dissipated in resistance [W]
        reflection_coefficient: Complex reflection coefficient Γ
        return_loss: Return loss in dB (|S11|)
        input_power: Total input power [W]
        reflected_power: Reflected power [W]
        accepted_power: Accepted power (input - reflected) [W]
        solve_time: Time to solve system [s]
    """

    frequency: float
    omega: float
    branch_currents: np.ndarray
    node_voltages: np.ndarray
    appended_voltages: np.ndarray
    input_impedance: complex
    input_current: complex
    power_dissipated: float
    reflection_coefficient: complex
    return_loss: float
    input_power: float
    reflected_power: float
    accepted_power: float
    solve_time: float
    # System energy balance (all sources, all antennas):
    total_input_power: float = 0.0  # delivered at all source terminals [W]
    total_power_dissipated: float = 0.0  # wire resistance + lumped loads [W]
    radiation_efficiency: Optional[float] = None  # 1 - losses / input; None without input


@dataclass
class SolverResult:
    """Complete solver results across frequency sweep.

    Attributes:
        frequencies: Frequency points [Hz]
        frequency_solutions: List of FrequencyPoint solutions
        impedance_real: Input resistance vs frequency [Ω]
        impedance_imag: Input reactance vs frequency [Ω]
        impedance_magnitude: |Z| vs frequency [Ω]
        impedance_phase: Phase(Z) vs frequency [deg]
        reflection_coefficient: Γ vs frequency (complex)
        return_loss: Return loss vs frequency [dB]
        vswr: Voltage standing wave ratio vs frequency (relative to Z0)
        mismatch_loss: Mismatch loss vs frequency [dB]
        reference_impedance: Reference impedance for VSWR [Ω]
        n_nodes: Number of nodes in mesh
        n_edges: Number of edges in mesh
        n_branches: Total branches (edges + sources + loads)
        total_solve_time: Total computation time [s]
        configuration: Solver configuration used
    """

    frequencies: np.ndarray
    frequency_solutions: List[FrequencyPoint]
    impedance_real: np.ndarray
    impedance_imag: np.ndarray
    impedance_magnitude: np.ndarray
    impedance_phase: np.ndarray
    reflection_coefficient: np.ndarray
    return_loss: np.ndarray
    vswr: np.ndarray
    mismatch_loss: np.ndarray
    reference_impedance: float
    n_nodes: int
    n_edges: int
    n_branches: int
    total_solve_time: float
    configuration: SolverConfiguration


def solve_peec_frequency_sweep(
    nodes: np.ndarray,
    edges: List[List[int]],
    radii: np.ndarray,
    frequencies: np.ndarray,
    voltage_sources: Optional[List[VoltageSource]] = None,
    current_sources: Optional[List[CurrentSource]] = None,
    loads: Optional[List[Load]] = None,
    config: Optional[SolverConfiguration] = None,
    reference_impedance: float = 50.0,
    source_groups: Optional[List[int]] = None,
) -> SolverResult:
    """
    Solve PEEC system across a frequency sweep.

    This is the main entry point for the PEEC solver. It assembles the complete
    system and solves at each frequency point.

    Args:
        nodes: Node coordinates [m], shape (n_nodes, 3)
        edges: Edge connectivity list [[node1, node2], ...] (1-based indexing)
        radii: Wire radii [m], shape (n_edges,)
        frequencies: Frequency points to solve [Hz], shape (n_freq,)
        voltage_sources: List of voltage sources
        current_sources: Optional list of current sources
        loads: Optional list of loads
        config: Optional solver configuration
        reference_impedance: Reference impedance for VSWR calculation [Ω]
        source_groups: Antenna index per voltage source; balanced pairs are only
            formed within one antenna (default: all sources belong to one)

    Returns:
        SolverResult containing complete frequency sweep results

    Raises:
        ValueError: If input dimensions are invalid
        np.linalg.LinAlgError: If system is singular at any frequency

    Example:
        >>> nodes = np.array([[0, 0, 0], [0, 0, 0.05], [0, 0, 0.1]])
        >>> edges = [[1, 2], [2, 3]]
        >>> radii = np.array([0.001, 0.001])
        >>> freqs = np.logspace(6, 9, 50)  # 1 MHz to 1 GHz
        >>> vsrc = VoltageSource(node_start=2, node_end=0, value=1.0, impedance=50.0)
        >>> result = solve_peec_frequency_sweep(nodes, edges, radii, freqs, [vsrc])
        >>> print(f"Input impedance at 100 MHz: {result.frequency_solutions[25].input_impedance}")
    """
    start_time = time.time()

    # Set defaults
    config = config or SolverConfiguration()
    current_sources = current_sources or []
    voltage_sources = voltage_sources or []
    loads = loads or []

    # Validate inputs
    n_nodes = len(nodes)
    n_edges = len(edges)

    if len(radii) != n_edges:
        raise ValueError(f"radii length {len(radii)} doesn't match edges length {n_edges}")

    if len(voltage_sources) == 0 and len(current_sources) == 0:
        raise ValueError("At least one voltage source or current source is required")

    # Ground plane: wires below it are invalid; wires touching it get a feed gap
    on_plane: set = set()
    if config.ground_plane:
        check_above_plane(np.asarray(nodes))
        unlifted = np.asarray(nodes, dtype=float)
        nodes = lift_feed_nodes(nodes, edges, radii)
        # nodes touching the plane (lifted to the feed gap): feeds there are monopole feeds
        on_plane = {k + 1 for k in np.flatnonzero(unlifted[:, 2] != np.asarray(nodes)[:, 2])}

    # Step 1: Build edge geometries and handle edges to/from ground
    # Ground is node 0. For edges to/from ground, we can't build full EdgeGeometry
    # but we can estimate their length and use simplified formulas.
    physical_edge_indices = []  # Edges between two non-ground nodes
    physical_edges_0based = []

    for i, edge in enumerate(edges):
        if edge[0] > 0 and edge[1] > 0:
            # Physical edge between two non-ground nodes
            physical_edge_indices.append(i)
            physical_edges_0based.append([edge[0] - 1, edge[1] - 1])

    # Build geometries for physical edges
    if len(physical_edges_0based) > 0:
        edge_geom_list = build_edge_geometries(nodes, physical_edges_0based)
        physical_radii = radii[physical_edge_indices]
    else:
        edge_geom_list = []
        physical_radii = np.array([])

    n_physical_edges = len(edge_geom_list)

    # Step 2: Assemble frequency-independent matrices
    # Inductance for physical edges (potential is node-based only)
    if n_physical_edges > 0:
        L_physical, dist_L_physical = assemble_inductance_matrix(edge_geom_list, physical_radii)
    else:
        L_physical = np.zeros((0, 0))
        dist_L_physical = np.zeros((0, 0))

    # For ground edges, use simplified formulas

    # Step 3: Build topology (frequency-independent)
    # Account for node indexing: mesh nodes are 1-based, with 0 as ground
    max_node = max(max(e) for e in edges)

    # Compute node-based potential matrix P (required for A'PA coupling)
    # This is (n_nodes × n_nodes) following the reference PEEC implementation
    # Uses Cap_Elem representation for each node
    n_nodes = len(nodes)
    if n_physical_edges > 0:
        # Filter edge list to only include physical edges (exclude ground edges)
        physical_edge_list = [edges[i] for i in physical_edge_indices]
        P_nodal, dist_P_nodal, cap_elem, radii_cap = assemble_nodal_potential_matrix_with_cap_elem(
            edge_geom_list, physical_edge_list, physical_radii, n_nodes
        )
    else:
        P_nodal = np.zeros((n_nodes, n_nodes))
        dist_P_nodal = np.zeros((n_nodes, n_nodes))
        np.zeros((3, 3, n_nodes))
        np.zeros((n_nodes, 2))

    # Balanced feeds (+V/-V from ground) are solved as one source across the gap:
    # two branches to infinity let a common-mode current flow whenever the
    # surroundings are not symmetric. Results are reported per original source.
    # Over a ground plane only pairs above it: node 0 is the plane, so a source to a
    # node on the plane is a real monopole feed (a vertical dipole's pair was 20 % off).
    solve_sources, source_map = gap_feed_sources(voltage_sources, source_groups, on_plane)

    A = build_incidence_matrix(edges, max_node, voltage_sources=solve_sources, loads=loads)

    A_app, n_appended = build_appended_incidence_matrix(solve_sources, loads, n_edges)

    n_solve_branches = A.shape[1]
    n_branches = n_edges + len(voltage_sources) + len(loads)  # reported layout

    # Prepare current source vector (frequency-independent positions)
    I_source = np.zeros(max_node, dtype=complex)
    for isrc in current_sources:
        if 0 < isrc.node <= max_node:
            I_source[isrc.node - 1] = isrc.value
        # Two-terminal current source: extract current at return node
        if isrc.node_end is not None and 0 < isrc.node_end <= max_node:
            I_source[isrc.node_end - 1] -= isrc.value

    # Retardation exp(-jkR)/R = 1/R - jk - ... The first-order term carries the
    # radiation resistance and is exact for every pair of elements (incl. self),
    # with weights normalised to 1:
    #   L: -jk μ0/4π (l_i t_i · l_j t_j)      P: -jk / (4π ε0)
    # The centre-distance phase only approximates it off the diagonal and drops
    # it on the diagonal; for a charge-neutral antenna the missing P part left a
    # spurious resistance (η/4π)·Σq_i², ~10x the true value for electrically
    # short antennas (issue #71).
    if n_physical_edges > 0:
        moments = np.array([e.length * e.direction for e in edge_geom_list])
        L_first_order = (MU_0 / (4 * np.pi)) * (moments @ moments.T)
    P_first_order = 1.0 / (4 * np.pi * EPSILON_0)

    # Ground plane: coupling to the mirrored wires, subtracted below
    use_images = config.ground_plane and n_physical_edges > 0
    if use_images:
        L_img, dist_L_img, L_first_order_img = image_inductance(edge_geom_list, physical_radii)
        P_img, dist_P_img = image_potential(
            cap_elem,
            radii_cap,
            pieces=build_cell_pieces(edge_geom_list, physical_edge_list, physical_radii, n_nodes),
            junctions=junction_nodes(physical_edge_list, n_nodes),
        )

    # Step 4: Solve at each frequency
    frequency_solutions = []

    # Speed of light for retarded potential calculation
    c0 = C_0

    for freq in frequencies:
        freq_start = time.time()
        omega = 2 * np.pi * freq

        # Retardation: static + exact first-order term (see above) + the higher
        # orders from the centre-distance phase.
        if n_physical_edges > 0:
            beta = omega / c0
            L_physical_retarded = _retard(L_physical, dist_L_physical, L_first_order, beta)
            P_nodal_retarded = _retard(P_nodal, dist_P_nodal, P_first_order, beta)
            if use_images:
                L_physical_retarded = L_physical_retarded - _retard(
                    L_img, dist_L_img, L_first_order_img, beta
                )
                P_nodal_retarded = P_nodal_retarded - _retard(
                    P_img, dist_P_img, P_first_order, beta
                )
        else:
            L_physical_retarded = L_physical
            P_nodal_retarded = P_nodal

        # Assemble frequency-dependent inductance matrix with retardation
        L_full = np.zeros((n_edges, n_edges), dtype=complex)

        # Place physical edge contributions (with retardation)
        if n_physical_edges > 0:
            for i, idx_i in enumerate(physical_edge_indices):
                for j, idx_j in enumerate(physical_edge_indices):
                    L_full[idx_i, idx_j] = L_physical_retarded[i, j]

        # Assemble frequency-dependent resistance matrix
        R = np.zeros((n_edges, n_edges))

        # Physical edges: use full PEEC resistance calculation
        if n_physical_edges > 0:
            R_physical = assemble_resistance_matrix(
                edge_geom_list,
                physical_radii,
                frequency=freq,
                resistivity=config.resistivity,
                # config holds the RELATIVE mu_r; the resistance model expects H/m.
                # Passing mu_r made the skin depth ~890x too thin (issue #70).
                permeability=MU_0 * config.permeability,
                include_skin_effect=config.include_skin_effect,
            )
            for i, idx_i in enumerate(physical_edge_indices):
                for j, idx_j in enumerate(physical_edge_indices):
                    R[idx_i, idx_j] = R_physical[i, j]

            # Internal inductance (field inside the wire), with the skin-effect model:
            # Im of the exact internal impedance / ω. Not retarded, no image part.
            if config.include_skin_effect and freq > 0:
                for i, idx_i in enumerate(physical_edge_indices):
                    z_int = compute_internal_impedance(
                        edge_geom_list[i].length,
                        physical_radii[i],
                        freq,
                        config.resistivity,
                        MU_0 * config.permeability,
                    )
                    L_full[idx_i, idx_i] += z_int.imag / omega

        # Assemble impedance matrix Z(ω)
        # Pass node-based P matrix with retardation for A'PA coupling term
        Z = assemble_impedance_matrix(
            R, L_full, P_nodal_retarded, A, omega, voltage_sources=solve_sources, loads=loads
        )

        # Assemble system matrix (only use A_app, per PEEC formulation)
        system_matrix = assemble_system_matrix(Z, A_app)

        # Assemble source vector with capacitive coupling (use retarded P)
        source_vector = assemble_source_vector(
            solve_sources, current_sources, A, P_nodal_retarded, omega, n_edges, n_appended
        )

        # Solve system
        I_solved, V_app = solve_peec_system(system_matrix, source_vector, n_solve_branches)

        # Compute node voltages (per PEEC: V = (1/jω)*(P*I_source + P*A*I))
        V = compute_node_voltages(I_solved, I_source, A, P_nodal_retarded, omega)

        # Branch currents in the reported layout: one entry per original voltage
        # source (a gap source's current as +I / -I for the two sources it replaced)
        n_solve_vs = len(solve_sources)
        I_vs = np.array([sign * I_solved[n_edges + k] for k, sign in source_map], dtype=complex)
        I = np.concatenate([I_solved[:n_edges], I_vs, I_solved[n_edges + n_solve_vs :]])

        # Compute input impedance/admittance
        if len(voltage_sources) > 0:
            # Voltage source excitation: compute input impedance Z = V/I
            vsrc_branch_idx = n_edges  # First voltage source after edges
            input_current = I[vsrc_branch_idx]
            input_voltage = voltage_sources[0].value
            partner = _balanced_voltage_partner(voltage_sources)
            if partner is not None:
                # Balanced feed: port voltage across the gap = V(+) - V(-)
                input_voltage = voltage_sources[0].value - voltage_sources[partner].value

            if np.abs(input_current) > 1e-12:
                input_impedance = input_voltage / input_current
            else:
                input_impedance = np.inf + 0j

        elif len(current_sources) > 0:
            # Current source excitation: compute input impedance Z = V_port / I
            # Convention matches the voltage source path (Z = V_src / I_src):
            #   - Explicit two-terminal source (node_end set): differential V[start] - V[end]
            #   - Single-terminal / balanced-pair (node_end=None): single-ended V[node]
            isrc = current_sources[0]
            isrc_node = isrc.node
            if isrc_node > 0:
                V_start = V[isrc_node - 1]
            else:
                V_start = 0.0 + 0j

            cs_partner = _balanced_current_partner(current_sources)
            if isrc.node_end is not None and isrc.node_end > 0:
                # Explicit two-terminal: differential port voltage
                input_voltage = V_start - V[isrc.node_end - 1]
            elif cs_partner is not None and current_sources[cs_partner].node > 0:
                # Balanced pair (+I / -I into the two gap nodes): differential
                input_voltage = V_start - V[current_sources[cs_partner].node - 1]
            else:
                # Single-terminal source against ground
                input_voltage = V_start

            input_current = isrc.value

            if np.abs(input_current) > 1e-12:
                input_impedance = input_voltage / input_current
            else:
                input_impedance = np.inf + 0j

        else:
            # No sources - undefined impedance
            input_impedance = np.nan + 0j

        # Compute power dissipated in resistances
        # Peak phasors, like input_power below: P = 1/2 Re(I^H R I) (issue #72)
        I_edges = I[:n_edges]
        power_dissipated = 0.5 * np.real(np.conj(I_edges) @ R @ I_edges)

        # Compute port parameters relative to reference impedance
        Z0 = reference_impedance
        reflection_coefficient = (input_impedance - Z0) / (input_impedance + Z0)
        gamma_mag = np.abs(reflection_coefficient)

        # Return loss in dB: RL = -20*log10(|Γ|)
        return_loss = -20.0 * np.log10(gamma_mag + 1e-12)  # Add epsilon to avoid log(0)
        return_loss = np.clip(return_loss, 0.0, 100.0)  # Clip to reasonable range

        # Power quantities
        # Input power: P_in = 0.5 * |V|² / Z0 (assuming voltage source with Z0)
        # Or more accurately: P_in = 0.5 * Re(V * I*)
        input_power = 0.5 * np.real(input_voltage * np.conj(input_current))

        # Reflected power: P_refl = |Γ|² * P_in
        reflected_power = gamma_mag**2 * input_power

        # Accepted power: P_acc = P_in - P_refl = (1 - |Γ|²) * P_in
        accepted_power = input_power - reflected_power

        # System energy balance: power delivered at every source's terminals and
        # lost in wires and loads; the rest is radiated (lossless check:
        # tests/integration/test_peec_energy_balance.py).
        n_vs = len(voltage_sources)
        total_input_power = 0.0
        for k, vs in enumerate(voltage_sources):
            i_k = I[n_edges + k]
            total_input_power += 0.5 * float(np.real(vs.value * np.conj(i_k)))
            total_input_power -= 0.5 * vs.R * abs(i_k) ** 2  # internal series R
        for cs in current_sources:
            v_node = V[cs.node - 1] if 0 < cs.node <= len(V) else 0.0
            if cs.node_end is not None and 0 < cs.node_end <= len(V):
                v_node = v_node - V[cs.node_end - 1]
            total_input_power += 0.5 * float(np.real(v_node * np.conj(cs.value)))
        load_loss = sum(0.5 * ld.R * abs(I[n_edges + n_vs + k]) ** 2 for k, ld in enumerate(loads))
        total_power_dissipated = float(power_dissipated) + float(load_loss)
        radiation_efficiency = (
            float(np.clip(1.0 - total_power_dissipated / total_input_power, 0.0, 1.0))
            if total_input_power > 0
            else None
        )

        freq_time = time.time() - freq_start

        # Store solution
        logger.debug(
            f"Storing branch_currents: I.shape={I.shape}, n_edges={n_edges}, n_branches={n_branches}"
        )
        solution = FrequencyPoint(
            frequency=freq,
            omega=omega,
            branch_currents=I.copy(),  # Store ALL branch currents (including voltage source, current source, and load currents)
            node_voltages=V.copy(),
            appended_voltages=V_app.copy(),
            input_impedance=input_impedance,
            input_current=input_current,
            power_dissipated=power_dissipated,
            reflection_coefficient=reflection_coefficient,
            return_loss=return_loss,
            input_power=input_power,
            reflected_power=reflected_power,
            accepted_power=accepted_power,
            solve_time=freq_time,
            total_input_power=total_input_power,
            total_power_dissipated=total_power_dissipated,
            radiation_efficiency=radiation_efficiency,
        )

        frequency_solutions.append(solution)

    # Step 5: Post-process results
    impedances = np.array([sol.input_impedance for sol in frequency_solutions])
    impedance_real = np.real(impedances)
    impedance_imag = np.imag(impedances)
    impedance_magnitude = np.abs(impedances)
    impedance_phase = np.angle(impedances, deg=True)

    # Extract reflection coefficients and return loss
    reflection_coefficients = np.array([sol.reflection_coefficient for sol in frequency_solutions])
    return_losses = np.array([sol.return_loss for sol in frequency_solutions])

    # Compute VSWR relative to reference impedance
    # VSWR = (1 + |Γ|) / (1 - |Γ|) where Γ = (Z - Z0) / (Z + Z0)
    gamma = (impedances - reference_impedance) / (impedances + reference_impedance)
    gamma_mag = np.abs(gamma)
    vswr = (1 + gamma_mag) / (1 - gamma_mag + 1e-10)  # Add epsilon to avoid division by zero
    vswr = np.clip(vswr, 1.0, 100.0)  # Clip extreme values

    # Compute mismatch loss: ML = -10*log10(1 - |Γ|²) [dB]
    # |Γ| can exceed 1 numerically (or for active loads): clamp before log10
    mismatch_loss = -10.0 * np.log10(np.clip(1.0 - gamma_mag**2, 1e-12, None))
    mismatch_loss = np.clip(mismatch_loss, 0.0, 50.0)  # Clip to reasonable range

    total_time = time.time() - start_time

    return SolverResult(
        frequencies=frequencies,
        frequency_solutions=frequency_solutions,
        impedance_real=impedance_real,
        impedance_imag=impedance_imag,
        impedance_magnitude=impedance_magnitude,
        impedance_phase=impedance_phase,
        reflection_coefficient=reflection_coefficients,
        return_loss=return_losses,
        vswr=vswr,
        mismatch_loss=mismatch_loss,
        reference_impedance=reference_impedance,
        n_nodes=max_node,
        n_edges=n_edges,
        n_branches=n_branches,
        total_solve_time=total_time,
        configuration=config,
    )


def solve_single_frequency(
    nodes: np.ndarray,
    edges: List[List[int]],
    radii: np.ndarray,
    frequency: float,
    voltage_sources: List[VoltageSource],
    current_sources: Optional[List[CurrentSource]] = None,
    loads: Optional[List[Load]] = None,
    config: Optional[SolverConfiguration] = None,
    source_groups: Optional[List[int]] = None,
) -> FrequencyPoint:
    """
    Solve PEEC system at a single frequency.

    Convenience wrapper for single-frequency solutions.

    Args:
        nodes: Node coordinates [m], shape (n_nodes, 3)
        edges: Edge connectivity list [[node1, node2], ...]
        radii: Wire radii [m], shape (n_edges,)
        frequency: Frequency to solve [Hz]
        voltage_sources: List of voltage sources
        current_sources: Optional list of current sources
        loads: Optional list of loads
        config: Optional solver configuration

    Returns:
        FrequencyPoint solution at specified frequency
    """
    result = solve_peec_frequency_sweep(
        nodes,
        edges,
        radii,
        np.array([frequency]),
        voltage_sources,
        current_sources,
        loads,
        config,
        source_groups=source_groups,
    )

    return result.frequency_solutions[0]


def compute_resonant_frequency(result: SolverResult) -> Optional[float]:
    """
    Find resonant frequency where reactance crosses zero.

    Args:
        result: Solver result from frequency sweep

    Returns:
        Resonant frequency [Hz], or None if not found in sweep range
    """
    # Find zero crossings of reactance
    reactance = result.impedance_imag

    # Look for sign changes
    for i in range(len(reactance) - 1):
        if reactance[i] * reactance[i + 1] < 0:
            # Linear interpolation to find zero crossing
            f1, f2 = result.frequencies[i], result.frequencies[i + 1]
            x1, x2 = reactance[i], reactance[i + 1]

            # f_res = f1 - x1 * (f2 - f1) / (x2 - x1)
            f_res = f1 + (0 - x1) * (f2 - f1) / (x2 - x1)
            return f_res

    return None


def compute_bandwidth(
    result: SolverResult, vswr_limit: float = 2.0
) -> Tuple[Optional[float], Optional[float], Optional[float]]:
    """
    Compute bandwidth where VSWR < limit.

    Args:
        result: Solver result from frequency sweep
        vswr_limit: VSWR threshold (default: 2.0)

    Returns:
        Tuple of (f_low, f_high, bandwidth_pct):
            - f_low: Lower bandwidth edge [Hz]
            - f_high: Upper bandwidth edge [Hz]
            - bandwidth_pct: Fractional bandwidth [%]
        Returns (None, None, None) if no valid bandwidth found
    """
    # Find frequencies where VSWR < limit
    valid = result.vswr < vswr_limit

    if not np.any(valid):
        return None, None, None

    # Find continuous region
    # For simplicity, take the first continuous region
    valid_indices = np.where(valid)[0]

    if len(valid_indices) == 0:
        return None, None, None

    # Find continuous segments
    segments = []
    start = valid_indices[0]

    for i in range(1, len(valid_indices)):
        if valid_indices[i] != valid_indices[i - 1] + 1:
            # Gap found, end current segment
            segments.append((start, valid_indices[i - 1]))
            start = valid_indices[i]

    # Add final segment
    segments.append((start, valid_indices[-1]))

    # Take the widest segment
    widest_segment = max(segments, key=lambda s: s[1] - s[0])
    i_low, i_high = widest_segment

    f_low = result.frequencies[i_low]
    f_high = result.frequencies[i_high]
    f_center = (f_low + f_high) / 2
    bandwidth_pct = 100 * (f_high - f_low) / f_center

    return f_low, f_high, bandwidth_pct


def compute_radiation_efficiency(
    accepted_power: float, power_dissipated: float, radiated_power: Optional[float] = None
) -> Optional[float]:
    """
    Compute radiation efficiency.

    Args:
        accepted_power: Power accepted by antenna (input - reflected) [W]
        power_dissipated: Power dissipated in resistance [W]
        radiated_power: Power radiated (from far-field integration) [W]
                       If None, efficiency cannot be computed

    Returns:
        Radiation efficiency [0-1], or None if radiated_power not available

    Note:
        η_rad = P_rad / P_accepted = P_rad / (P_rad + P_loss)
        Requires far-field computation to determine P_rad
    """
    if radiated_power is None:
        return None

    if accepted_power < 1e-12:
        return None

    efficiency = radiated_power / accepted_power
    return np.clip(efficiency, 0.0, 1.0)


def compute_antenna_gain(directivity: float, efficiency: float) -> float:
    """
    Compute antenna gain from directivity and efficiency.

    Args:
        directivity: Directivity (dimensionless)
        efficiency: Radiation efficiency [0-1]

    Returns:
        Gain (dimensionless): G = η * D

    Note:
        - Gain in dBi: G_dBi = 10*log10(G)
        - Requires far-field computation for directivity
    """
    return efficiency * directivity


def compute_q_factor(f_resonant: float, bandwidth: float) -> float:
    """
    Compute quality factor (Q) of resonance.

    Args:
        f_resonant: Resonant frequency [Hz]
        bandwidth: -3dB bandwidth [Hz]

    Returns:
        Quality factor Q = f0 / BW
    """
    if bandwidth < 1e-6:
        return np.inf

    return f_resonant / bandwidth


# ========== Multi-Antenna Solver ==========


@dataclass
class MergedAntennaSystem:
    """Combined multi-antenna system ready for solving."""

    # Combined geometry
    nodes: np.ndarray  # Combined node coordinates
    edges: List[List[int]]  # Combined edge connectivity (renumbered)
    radii: np.ndarray  # Combined radii

    # Combined sources/loads (renumbered)
    voltage_sources: List[VoltageSource]
    current_sources: List[CurrentSource]
    loads: List[Load]

    # Per-antenna offsets for solution distribution
    antenna_offsets: List[Dict]  # [{antenna_id, start_stick, n_sticks, start_point, n_points, ...}]

    # Global counts
    n_total_sticks: int
    n_total_points: int
    n_total_voltage_sources: int
    n_total_current_sources: int
    n_total_loads: int
    n_total_appended: int


def check_parallel_voltage_sources(antennas: List) -> None:
    """Reject ideal voltage sources that force different voltages between the same two nodes.

    The system matrix is singular then, and the result would be meaningless.

    Raises:
        ValueError: If an antenna has such a pair of sources.
    """
    for antenna in antennas:
        seen: Dict[Tuple[int, int], complex] = {}
        for vs in antenna.voltage_sources:
            if vs.R or vs.L or vs.C_inv:
                continue
            swap = vs.node_start > vs.node_end
            pair = (vs.node_end, vs.node_start) if swap else (vs.node_start, vs.node_end)
            value = -complex(vs.value) if swap else complex(vs.value)
            other = seen.setdefault(pair, value)
            if abs(other - value) > 1e-9 * max(abs(other), abs(value)):
                raise ValueError(
                    "Two voltage sources with different values are connected between the same "
                    "two nodes. Remove one of them or add a series resistance."
                )


def merge_antennas(antennas: List, config: SolverConfiguration) -> MergedAntennaSystem:
    """
    Merge multiple antennas into a unified system.

    Combines geometry, renumbers nodes with offsets, tracks per-antenna metadata.
    Follows the reference PEEC multi-antenna merge implementation.

    Args:
        antennas: List of AntennaInput objects from schemas
        config: Solver configuration

    Returns:
        MergedAntennaSystem with combined geometry and offset tracking
    """
    # Initialize global counters
    n_sticks_total = 0
    n_points_total = 0
    n_voltage_sources_total = 0
    n_current_sources_total = 0
    n_loads_total = 0
    n_appended_total = 0

    # Storage for combined system
    combined_nodes = []
    combined_edges = []
    combined_radii = []
    combined_voltage_sources = []
    combined_current_sources = []
    combined_loads = []
    antenna_offsets = []

    for antenna in antennas:
        # Get antenna dimensions
        n_sticks = len(antenna.edges)
        n_points = len(antenna.nodes)
        n_voltage = len(antenna.voltage_sources)
        n_current = len(antenna.current_sources)
        n_load = len(antenna.loads)

        logger.debug(
            f"Antenna {antenna.antenna_id}: {n_sticks} edges, {n_points} nodes, "
            f"{n_voltage} voltage sources, {n_current} current sources, {n_load} loads"
        )
        if n_voltage > 0:
            for i, vs in enumerate(antenna.voltage_sources):
                logger.debug(
                    f"  Voltage source {i}: {vs.node_start} → {vs.node_end}, value={vs.value}"
                )

        # Count appended nodes (negative indices in sources/loads)
        appended_nodes = set()
        for vs in antenna.voltage_sources:
            if vs.node_start < 0:
                appended_nodes.add(vs.node_start)
            if vs.node_end < 0:
                appended_nodes.add(vs.node_end)
        for cs in antenna.current_sources:
            if cs.node < 0:
                appended_nodes.add(cs.node)
        for ld in antenna.loads:
            if ld.node_start < 0:
                appended_nodes.add(ld.node_start)
            if ld.node_end < 0:
                appended_nodes.add(ld.node_end)
        n_appended = len(appended_nodes)

        # Store offsets for this antenna (1-based)
        offset = {
            "antenna_id": antenna.antenna_id,
            "start_stick": n_sticks_total + 1,
            "n_sticks": n_sticks,
            "start_point": n_points_total + 1,
            "n_points": n_points,
            "start_voltage": n_voltage_sources_total + 1,
            "n_voltage": n_voltage,
            "start_current": n_current_sources_total + 1,
            "n_current": n_current,
            "start_load": n_loads_total + 1,
            "n_load": n_load,
            "start_appended": n_appended_total + 1,
            "n_appended": n_appended,
        }
        antenna_offsets.append(offset)

        # Add nodes (convert from list to array if needed)
        nodes_array = np.array(antenna.nodes)
        combined_nodes.append(nodes_array)

        # Renumber edges: positive indices += (start_point - 1)
        for edge in antenna.edges:
            node_start = edge[0]
            node_end = edge[1]

            # Renumber positive indices
            if node_start > 0:
                node_start += offset["start_point"] - 1
            elif node_start < 0:  # Negative: appended nodes
                node_start -= offset["start_appended"] - 1
            # node_start == 0 (ground) stays unchanged

            if node_end > 0:
                node_end += offset["start_point"] - 1
            elif node_end < 0:
                node_end -= offset["start_appended"] - 1

            combined_edges.append([node_start, node_end])

        # Add radii
        combined_radii.extend(antenna.radii)

        # Renumber voltage sources
        for vs in antenna.voltage_sources:
            node_start = vs.node_start
            node_end = vs.node_end

            if node_start > 0:
                node_start += offset["start_point"] - 1
            elif node_start < 0:
                node_start -= offset["start_appended"] - 1

            if node_end > 0:
                node_end += offset["start_point"] - 1
            elif node_end < 0:
                node_end -= offset["start_appended"] - 1

            combined_voltage_sources.append(
                VoltageSource(
                    node_start=node_start,
                    node_end=node_end,
                    value=vs.value,
                    R=getattr(vs, "R", 0.0),
                    L=getattr(vs, "L", 0.0),
                    C_inv=getattr(vs, "C_inv", 0.0),
                )
            )

        # Renumber current sources
        for cs in antenna.current_sources:
            node = cs.node

            if node > 0:
                node += offset["start_point"] - 1
            elif node < 0:
                node -= offset["start_appended"] - 1

            cs_node_end = getattr(cs, "node_end", None)
            if cs_node_end is not None:
                if cs_node_end > 0:
                    cs_node_end += offset["start_point"] - 1
                elif cs_node_end < 0:
                    cs_node_end -= offset["start_appended"] - 1

            combined_current_sources.append(
                CurrentSource(node=node, value=cs.value, node_end=cs_node_end)
            )

        # Renumber loads
        for ld in antenna.loads:
            node_start = ld.node_start
            node_end = ld.node_end

            if node_start > 0:
                node_start += offset["start_point"] - 1
            elif node_start < 0:
                node_start -= offset["start_appended"] - 1

            if node_end > 0:
                node_end += offset["start_point"] - 1
            elif node_end < 0:
                node_end -= offset["start_appended"] - 1

            combined_loads.append(
                Load(
                    node_start=node_start,
                    node_end=node_end,
                    R=getattr(ld, "R", 0.0),
                    L=getattr(ld, "L", 0.0),
                    C_inv=getattr(ld, "C_inv", 0.0),
                )
            )

        # Update global counters
        n_sticks_total += n_sticks
        n_points_total += n_points
        n_voltage_sources_total += n_voltage
        n_current_sources_total += n_current
        n_loads_total += n_load
        n_appended_total += n_appended

    # Combine nodes array
    combined_nodes_array = np.vstack(combined_nodes) if combined_nodes else np.array([])
    combined_radii_array = np.array(combined_radii)

    return MergedAntennaSystem(
        nodes=combined_nodes_array,
        edges=combined_edges,
        radii=combined_radii_array,
        voltage_sources=combined_voltage_sources,
        current_sources=combined_current_sources,
        loads=combined_loads,
        antenna_offsets=antenna_offsets,
        n_total_sticks=n_sticks_total,
        n_total_points=n_points_total,
        n_total_voltage_sources=n_voltage_sources_total,
        n_total_current_sources=n_current_sources_total,
        n_total_loads=n_loads_total,
        n_total_appended=n_appended_total,
    )


def distribute_solution(solution: FrequencyPoint, merged_system: MergedAntennaSystem) -> List[Dict]:
    """
    Distribute combined solution back to individual antennas.

    Slices solution vectors using stored offsets.
    Follows the reference PEEC solution distribution implementation.

    Args:
        solution: FrequencyPoint from combined system solve
        merged_system: MergedAntennaSystem with offset tracking

    Returns:
        List of per-antenna solution dicts matching AntennaSolution schema
    """
    # Extract solution vectors
    X_I = (
        solution.branch_currents
    )  # [edge_currents, voltage_source_currents, current_source_currents, load_currents]
    X_V = np.concatenate(
        [solution.node_voltages, solution.appended_voltages]
    )  # [node_voltages, appended_voltages]

    # Debug logging
    logger.debug(f"distribute_solution: X_I.shape={X_I.shape}, X_V.shape={X_V.shape}")
    logger.debug(
        f"  n_total_sticks={merged_system.n_total_sticks}, "
        f"n_total_voltage_sources={merged_system.n_total_voltage_sources}"
    )

    # Slice indices (convert to 0-based for Python)
    i_voltage_start = merged_system.n_total_sticks
    i_current_start = i_voltage_start + merged_system.n_total_voltage_sources
    i_load_start = i_current_start + merged_system.n_total_current_sources
    i_appended_start = merged_system.n_total_points

    antenna_solutions = []

    for offset in merged_system.antenna_offsets:
        offset["antenna_id"]

        # Extract edge currents (0-based slicing)
        start_stick_0 = offset["start_stick"] - 1
        end_stick_0 = start_stick_0 + offset["n_sticks"]
        branch_currents = X_I[start_stick_0:end_stick_0]

        # Extract voltage source currents
        start_voltage_0 = i_voltage_start + offset["start_voltage"] - 1
        end_voltage_0 = start_voltage_0 + offset["n_voltage"]
        voltage_source_currents = X_I[start_voltage_0:end_voltage_0]  # empty if none

        # Extract current source currents
        start_current_0 = i_current_start + offset["start_current"] - 1
        end_current_0 = start_current_0 + offset["n_current"]
        current_source_currents = X_I[start_current_0:end_current_0]

        # Extract load currents
        start_load_0 = i_load_start + offset["start_load"] - 1
        end_load_0 = start_load_0 + offset["n_load"]
        load_currents = X_I[start_load_0:end_load_0]

        # Extract node voltages
        start_point_0 = offset["start_point"] - 1
        end_point_0 = start_point_0 + offset["n_points"]
        node_voltages = X_V[start_point_0:end_point_0]

        # Extract appended voltages
        start_appended_0 = i_appended_start + offset["start_appended"] - 1
        end_appended_0 = start_appended_0 + offset["n_appended"]
        appended_voltages = (
            X_V[start_appended_0:end_appended_0] if offset["n_appended"] > 0 else X_V[:0]
        )

        # Compute input impedance from first voltage source (if exists),
        # or from first current source (differential port voltage) otherwise.
        input_impedance = None
        if offset["n_voltage"] > 0 and len(voltage_source_currents) > 0:
            # Z = V_source / I_source. start_voltage_0 indexes the branch-current
            # vector (offset by the edges), not the source list: using it here
            # found no sources, fell back to 1 V and halved balanced-feed
            # impedances (issue #71 follow-up).
            vs_idx_0 = offset["start_voltage"] - 1  # 0-based into merged voltage sources
            antenna_vs = merged_system.voltage_sources[vs_idx_0 : vs_idx_0 + offset["n_voltage"]]
            vs_value = antenna_vs[0].value
            partner = _balanced_voltage_partner(antenna_vs)
            if partner is not None:
                # Balanced feed: port voltage across the gap = V(+) - V(-)
                vs_value = antenna_vs[0].value - antenna_vs[partner].value
            I_source = voltage_source_currents[0]
            if abs(I_source) > 1e-12:
                input_impedance = vs_value / I_source
        elif offset["n_current"] > 0:
            # Current source excitation: Z = V_port / I (same convention as single-freq path)
            # Explicit two-terminal source → differential; otherwise single-ended.
            cs_global_idx = offset["start_current"] - 1  # 0-based index into merged CS list
            pt_offset = offset["start_point"] - 1  # node renumber offset (added during merge)
            n_pts = offset["n_points"]

            if cs_global_idx < len(merged_system.current_sources):
                cs0 = merged_system.current_sources[cs_global_idx]
                if cs0.node > 0:
                    loc0 = cs0.node - pt_offset - 1
                    V_start = node_voltages[loc0] if 0 <= loc0 < n_pts else 0.0 + 0j
                else:
                    V_start = 0.0 + 0j

                antenna_cs = merged_system.current_sources[
                    cs_global_idx : cs_global_idx + offset["n_current"]
                ]
                cs_partner = _balanced_current_partner(antenna_cs)
                if cs0.node_end is not None and cs0.node_end > 0:
                    # Explicit two-terminal: differential port voltage
                    loc1 = cs0.node_end - pt_offset - 1
                    input_voltage = V_start - (
                        node_voltages[loc1] if 0 <= loc1 < n_pts else 0.0 + 0j
                    )
                elif cs_partner is not None and antenna_cs[cs_partner].node > 0:
                    # Balanced pair: differential across the gap
                    loc1 = antenna_cs[cs_partner].node - pt_offset - 1
                    input_voltage = V_start - (
                        node_voltages[loc1] if 0 <= loc1 < n_pts else 0.0 + 0j
                    )
                else:
                    # Single-terminal source against ground
                    input_voltage = V_start

                if abs(cs0.value) > 1e-12:
                    input_impedance = input_voltage / cs0.value

        antenna_solutions.append(
            {
                "antenna_id": offset["antenna_id"],
                "branch_currents": branch_currents.tolist(),
                "voltage_source_currents": (
                    voltage_source_currents.tolist() if len(voltage_source_currents) > 0 else []
                ),
                "current_source_currents": (
                    current_source_currents.tolist() if len(current_source_currents) > 0 else []
                ),
                "load_currents": load_currents.tolist() if len(load_currents) > 0 else [],
                "node_voltages": node_voltages.tolist(),
                "appended_voltages": (
                    appended_voltages.tolist() if len(appended_voltages) > 0 else []
                ),
                "input_impedance": input_impedance,
            }
        )

    return antenna_solutions


def _finite_or_none(value) -> Optional[float]:
    """A finite float, else None (a non-finite solve reports no powers)."""
    return float(value) if value is not None and np.isfinite(value) else None


def solve_multi_antenna(
    antennas: List, frequency: float, config: Optional[SolverConfiguration] = None
) -> Dict:
    """
    Solve multiple antennas at a single frequency.

    Main entry point for multi-antenna solving. Merges antennas,
    solves combined system, distributes solution.

    Args:
        antennas: List of AntennaInput objects from schemas
        frequency: Frequency [Hz]
        config: Optional solver configuration

    Returns:
        Dict matching MultiAntennaSolutionResponse schema
    """
    if config is None:
        config = SolverConfiguration()

    start_time = time.time()

    # Merge antennas into unified system
    check_parallel_voltage_sources(antennas)
    merged = merge_antennas(antennas, config)

    # Solve combined system at single frequency
    solution = solve_single_frequency(
        nodes=merged.nodes,
        edges=merged.edges,
        radii=merged.radii,
        frequency=frequency,
        voltage_sources=merged.voltage_sources,
        current_sources=merged.current_sources,
        loads=merged.loads,
        config=config,
        # balanced feeds are paired within one antenna only
        source_groups=[
            a for a, off in enumerate(merged.antenna_offsets) for _ in range(off["n_voltage"])
        ],
    )

    # Distribute solution back to individual antennas
    antenna_solutions = distribute_solution(solution, merged)

    solve_time = time.time() - start_time

    return {
        "frequency": frequency,
        # Direct (non-iterative) solve: "converged" = solved with a finite result
        # (B28: was hardcoded True even for NaN/inf solutions)
        "converged": bool(np.all(np.isfinite(solution.branch_currents))),
        "antenna_solutions": antenna_solutions,
        "n_total_nodes": merged.n_total_points,
        "n_total_edges": merged.n_total_sticks,
        "solve_time": solve_time,
        # System energy balance: efficiency = 1 - losses / input (all antennas together)
        "input_power": _finite_or_none(getattr(solution, "total_input_power", None)),
        "power_dissipated": _finite_or_none(getattr(solution, "total_power_dissipated", None)),
        "radiation_efficiency": _finite_or_none(getattr(solution, "radiation_efficiency", None)),
        # With a ground plane, feeding against node 0 is the normal monopole feed
        "warnings": ([] if config.ground_plane else ground_feed_warnings(antennas))
        + coarse_mesh_warnings(antennas, frequency),
    }
