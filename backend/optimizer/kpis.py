"""Scalar KPIs of one solved PEEC design (the inputs of the cost function).

Pattern KPIs use the far field only where needed: a single direction, or one
great-circle cut at 1 deg, instead of a full sphere. Directivity in a direction is

    D(theta, phi) = 4 pi U(theta, phi) / P_rad,    P_rad = P_in - P_loss

with P_in and P_loss from the solver's power balance (exact for the PEEC model;
checked against the integrated pattern in the tests). Gain = efficiency * D.
D_max is the one KPI that needs a sphere (coarse grid + local refinement).

Angles are in degrees, theta from +z, phi from +x.
"""

from __future__ import annotations

import math
from typing import Any, Literal

import numpy as np
from pydantic import BaseModel, Field, model_validator

from backend.postprocessor.field import FAR_FIELD_DISTANCE, compute_far_field, compute_near_field
from backend.postprocessor.ground_plane import add_images, lower_hemisphere
from backend.solver.schemas import MultiAntennaRequest, MultiAntennaSolutionResponse

Z0_FREE = 376.730313668
DB_FLOOR = -100.0

KpiKind = Literal[
    "impedance",
    "directivity",
    "gain",
    "max_directivity",
    "front_to_back",
    "beamwidth",
    "sidelobe_level",
    "efficiency",
    "near_field",
]
ImpedancePart = Literal["re", "im", "abs", "s11_db", "vswr"]


class KpiSpec(BaseModel):
    """One KPI. `name` is how the cost function refers to it."""

    name: str = Field(min_length=1, max_length=40, pattern=r"^[A-Za-z_][A-Za-z0-9_]*$")
    kind: KpiKind
    element: str | None = Field(None, description="Antenna id (impedance): fed element")
    part: ImpedancePart = "re"
    z0: float = Field(50.0, gt=0)
    theta: float = Field(90.0, ge=0, le=180)
    phi: float = 0.0
    plane: Literal["phi", "theta"] = Field(
        "phi",
        description="Cut through the direction: 'phi' = constant phi (theta varies), "
        "'theta' = constant theta (phi varies)",
    )
    unit: Literal["dB", "linear"] = "dB"
    point: tuple[float, float, float] | None = None
    field: Literal["E", "H"] = "E"

    @model_validator(mode="after")
    def _check(self):
        if self.kind == "near_field" and self.point is None:
            raise ValueError(f"KPI '{self.name}': near field needs a point")
        return self


def _db(x: float) -> float:
    return 10 * math.log10(x) if x > 0 else DB_FLOOR


class _Field:
    """Far field of a solved design (currents and geometry merged over all antennas)."""

    def __init__(self, request: MultiAntennaRequest, solution: MultiAntennaSolutionResponse):
        nodes, edges, currents, offset = [], [], [], 0
        by_id = {s.antenna_id: s for s in solution.antenna_solutions}
        for a in request.antennas:
            s = by_id[a.antenna_id]
            nodes += a.nodes
            for e in a.edges:
                edges.append(
                    [e[0] + offset if e[0] > 0 else e[0], e[1] + offset if e[1] > 0 else e[1]]
                )
            currents += list(s.branch_currents)[: len(a.edges)]
            offset += len(a.nodes)
        nodes_a, edges_a, cur = np.array(nodes, float), np.array(edges), np.array(currents, complex)
        # Edges to ground or appended nodes carry no radiating length here
        keep = np.all(edges_a > 0, axis=1)
        self.nodes, self.edges, self.currents = nodes_a, edges_a[keep], cur[keep]
        self.ground = bool(request.config.ground_plane)
        if self.ground:
            self.nodes, self.edges, self.currents = add_images(
                self.nodes, self.edges, self.currents
            )
        self.freq = float(request.frequency)
        p_in = solution.input_power
        p_loss = solution.power_dissipated or 0.0
        self.p_rad = (p_in - p_loss) if p_in is not None else None
        self.efficiency = solution.radiation_efficiency
        self._sphere: float | None = None

    def intensity(self, theta: np.ndarray, phi: np.ndarray) -> np.ndarray:
        """U on the grid theta x phi (radians), shape (n_theta, n_phi)."""
        E, _ = compute_far_field(
            np.array([self.freq]), self.currents[None, :], self.nodes, self.edges, theta, phi
        )
        U = (
            FAR_FIELD_DISTANCE**2
            * (np.abs(E[0, ..., 0]) ** 2 + np.abs(E[0, ..., 1]) ** 2)
            / (2 * Z0_FREE)
        )
        if self.ground:
            U[lower_hemisphere(theta)] = 0.0
        return U

    def radiated_power(self) -> float:
        if self.p_rad is not None and self.p_rad > 0:
            return self.p_rad
        if self._sphere is None:  # no power balance: integrate a sphere
            th = np.linspace(0, np.pi, 91)
            ph = np.linspace(0, 2 * np.pi, 181)
            U = self.intensity(th, ph)
            self._sphere = float(np.trapezoid(np.trapezoid(U, ph, axis=1) * np.sin(th), th))
        return self._sphere

    def directivity(self, theta_deg: float, phi_deg: float) -> float:
        U = self.intensity(np.radians([theta_deg]), np.radians([phi_deg]))[0, 0]
        return 4 * math.pi * float(U) / self.radiated_power()

    def cut(
        self, theta_deg: float, phi_deg: float, plane: str
    ) -> tuple[np.ndarray, np.ndarray, int]:
        """Directivity on a full great circle (1 deg steps) through the direction.
        Returns (angle deg 0..359, D, index of the direction)."""
        psi = np.arange(360.0)
        if plane == "theta":  # constant theta, phi runs around
            th = np.radians([theta_deg])
            D = self.intensity(th, np.radians(psi))[0]
            start = int(round(phi_deg)) % 360
        else:  # constant phi: theta 0..180 on phi, then back over phi + 180
            ph = np.radians([phi_deg, phi_deg + 180.0])
            th = np.radians(np.arange(181.0))
            U = self.intensity(th, ph)
            D = np.concatenate([U[:, 0], U[179:0:-1, 1]])
            start = int(round(theta_deg))
        return psi, 4 * math.pi * D / self.radiated_power(), start

    def max_directivity(self) -> float:
        th = np.radians(np.linspace(0, 180, 37))
        ph = np.radians(np.linspace(0, 360, 73))
        U = self.intensity(th, ph)
        i, j = np.unravel_index(int(np.argmax(U)), U.shape)
        # refine around the coarse maximum (+-5 deg at 0.5 deg)
        t0, p0 = math.degrees(th[i]), math.degrees(ph[j])
        th2 = np.radians(np.clip(np.arange(t0 - 5, t0 + 5.01, 0.5), 0, 180))
        ph2 = np.radians(np.arange(p0 - 5, p0 + 5.01, 0.5))
        U2 = self.intensity(th2, ph2)
        return 4 * math.pi * float(max(U.max(), U2.max())) / self.radiated_power()


def _lobe(D: np.ndarray, start: int) -> tuple[int, np.ndarray]:
    """Index of the lobe maximum reached by climbing from `start` (periodic), and
    a mask of that lobe (down to its minima on both sides)."""
    n = len(D)
    m = start
    while True:
        left, right = D[(m - 1) % n], D[(m + 1) % n]
        if right > D[m] and right >= left:
            m = (m + 1) % n
        elif left > D[m]:
            m = (m - 1) % n
        else:
            break
    mask = np.zeros(n, bool)
    mask[m] = True
    for step in (1, -1):
        i = m
        for _ in range(n - 1):
            j = (i + step) % n
            if D[j] > D[i] or mask[j]:
                break
            mask[j] = True
            i = j
    return m, mask


def beamwidth(D: np.ndarray, start: int) -> float:
    """-3 dB width (deg, 1 deg sampling, linear interpolation) of the lobe at start."""
    n = len(D)
    m, _ = _lobe(D, start)
    half = D[m] / 2
    width = 0.0
    for step in (1, -1):
        i = m
        for _ in range(n // 2):
            j = (i + step) % n
            if D[j] < half:
                width += abs(step) * (D[i] - half) / (D[i] - D[j])
                break
            width += 1.0
            i = j
        else:
            return 360.0
    return float(width)


def sidelobe_level(D: np.ndarray, start: int) -> float:
    """Highest other lobe relative to the lobe at start, in dB. Positive when another
    lobe is stronger than the one in the given direction; mirror-symmetric lobes count."""
    m, mask = _lobe(D, start)
    n = len(D)
    others = [
        D[i]
        for i in range(n)
        if not mask[i] and D[i] >= D[(i - 1) % n] and D[i] >= D[(i + 1) % n] and D[i] > 0
    ]
    if not others:
        return DB_FLOOR
    return _db(max(others) / D[m])


def _impedance(spec: KpiSpec, solution: MultiAntennaSolutionResponse) -> float:
    sols = solution.antenna_solutions
    fed = [s for s in sols if s.input_impedance is not None]
    if spec.element is not None:
        fed = [s for s in fed if s.antenna_id == spec.element]
    if not fed:
        raise ValueError(f"KPI '{spec.name}': no fed element '{spec.element or ''}'")
    zin = fed[0].input_impedance
    assert zin is not None  # filtered above
    z = complex(zin)
    gamma = abs((z - spec.z0) / (z + spec.z0))
    return {
        "re": z.real,
        "im": z.imag,
        "abs": abs(z),
        "s11_db": 20 * math.log10(gamma) if gamma > 0 else DB_FLOOR,
        "vswr": (1 + gamma) / (1 - gamma) if gamma < 1 else math.inf,
    }[spec.part]


def compute_kpis(
    specs: list[KpiSpec], request: MultiAntennaRequest, solution: MultiAntennaSolutionResponse
) -> dict[str, float]:
    out: dict[str, float] = {}
    ff: _Field | None = None

    def field() -> _Field:
        nonlocal ff
        if ff is None:
            ff = _Field(request, solution)
        return ff

    for s in specs:
        if s.kind == "impedance":
            v = _impedance(s, solution)
        elif s.kind in ("directivity", "gain"):
            d = field().directivity(s.theta, s.phi)
            eff = field().efficiency
            if s.kind == "gain" and eff is not None:
                d *= eff
            v = _db(d) if s.unit == "dB" else d
        elif s.kind == "max_directivity":
            d = field().max_directivity()
            v = _db(d) if s.unit == "dB" else d
        elif s.kind == "front_to_back":
            front = field().directivity(s.theta, s.phi)
            back = field().directivity(180.0 - s.theta, s.phi + 180.0)
            ratio = front / back if back > 0 else math.inf
            v = min(_db(ratio), -DB_FLOOR) if s.unit == "dB" else ratio
        elif s.kind == "beamwidth":
            _, D, start = field().cut(s.theta, s.phi, s.plane)
            v = beamwidth(D, start)
        elif s.kind == "sidelobe_level":
            _, D, start = field().cut(s.theta, s.phi, s.plane)
            v = sidelobe_level(D, start)
        elif s.kind == "efficiency":
            eff = solution.radiation_efficiency
            v = float(eff) if eff is not None else math.nan
        else:  # near_field
            f = field()
            E, H = compute_near_field(
                np.array([f.freq]),
                f.currents[None, :],
                f.nodes,
                f.edges,
                np.array([s.point], float),
            )
            vec = (E if s.field == "E" else H)[0, 0]
            v = float(np.sqrt(np.sum(np.abs(vec) ** 2)))
        out[s.name] = float(v)
    return out


def catalog() -> list[dict[str, Any]]:
    """KPI kinds for the KPI editor."""
    return [
        {
            "kind": "impedance",
            "label": "Feed impedance / matching",
            "params": ["element", "part", "z0"],
        },
        {
            "kind": "directivity",
            "label": "Directivity in a direction",
            "params": ["theta", "phi", "unit"],
        },
        {"kind": "gain", "label": "Gain in a direction", "params": ["theta", "phi", "unit"]},
        {"kind": "max_directivity", "label": "Maximum directivity", "params": ["unit"]},
        {
            "kind": "front_to_back",
            "label": "Front-to-back ratio (direction vs. opposite)",
            "params": ["theta", "phi", "unit"],
        },
        {
            "kind": "beamwidth",
            "label": "-3 dB beamwidth [deg] in a cut",
            "params": ["theta", "phi", "plane"],
        },
        {
            "kind": "sidelobe_level",
            "label": "Side-lobe level [dB] in a cut",
            "params": ["theta", "phi", "plane"],
        },
        {"kind": "efficiency", "label": "Radiation efficiency", "params": []},
        {"kind": "near_field", "label": "|E| or |H| at a point", "params": ["point", "field"]},
    ]
