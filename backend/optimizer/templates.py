"""Parametrised PEEC designs to optimise, with a suggested setup.

Each template is a normal PEEC project design_state (elements with
expressions + variables, meshes built like the designer builds them) plus a
suggested set of design variables, KPIs, cost terms and optimizer settings.
All of them are small (3-5 thin wires, ~10 segments each) so one evaluation
takes a fraction of a second.
"""

from __future__ import annotations

from typing import Any, Callable

from backend.optimizer.peec_model import (
    apply_source_expressions,
    evaluate_variables,
    rebuild_element,
    resolve_expressions,
)

COLORS = ["#FF8C00", "#4169E1", "#2E8B57", "#C71585", "#8B4513", "#20B2AA"]


def _var(name: str, expression: str, unit: str = "", description: str = "") -> dict:
    return {"name": name, "expression": expression, "unit": unit, "description": description}


def _dipole(
    idx: int, name: str, expressions: dict[str, str], fed: bool, segments: int, phase_expr: str = ""
) -> dict:
    exprs = dict(expressions)
    if phase_expr:
        exprs["sourcePhase"] = phase_expr
    return {
        "id": f"element_{idx}",
        "type": "dipole",
        "name": name,
        "config": {
            "length": 0.5,
            "wire_radius": 0.001,
            "gap": 0.001 if fed else 0.0,
            "segments": segments,
            "center_position": [0.0, 0.0, 0.0],
            "orientation": [0.0, 0.0, 1.0],
        },
        "position": [0.0, 0.0, 0.0],
        "rotation": [0.0, 0.0, 0.0],
        "mesh": {"nodes": [], "edges": [], "radii": []},
        "sources": (
            [{"type": "voltage", "amplitude": {"real": 1.0, "imag": 0.0}, "tag": "feed"}]
            if fed
            else []
        ),
        "lumped_elements": [],
        "visible": True,
        "locked": False,
        "color": COLORS[idx % len(COLORS)],
        "expressions": exprs,
    }


def _mesh_all(design: dict) -> dict:
    """Build every element's mesh for the nominal variable values."""
    ctx = evaluate_variables(design["variables"])
    out = []
    for el in design["elements"]:
        resolved = resolve_expressions(el["expressions"], ctx)
        geometry = {k: v for k, v in resolved.items() if not k.startswith("source")}
        el = rebuild_element(el, geometry)
        apply_source_expressions(el, resolved)
        out.append(el)
    design["elements"] = out
    return design


def yagi3() -> dict[str, Any]:
    variables = [
        _var("freq", "300e6", "Hz", "Design frequency"),
        _var("wavelength", "C_0 / freq", "m"),
        _var("a_rel", "0.0034", "", "Wire radius / wavelength"),
        _var("L_r", "0.50", "λ", "Reflector length"),
        _var("L_d", "0.47", "λ", "Driven element length"),
        _var("L_dir", "0.44", "λ", "Director length"),
        _var("d_r", "0.20", "λ", "Reflector spacing (behind the driven element)"),
        _var("d_dir", "0.20", "λ", "Director spacing (in front of the driven element)"),
    ]
    r = "a_rel * wavelength"
    elements = [
        _dipole(
            0,
            "Reflector",
            {"length": "L_r * wavelength", "radius": r, "positionX": "-d_r * wavelength"},
            False,
            11,
        ),
        _dipole(
            1, "Driven", {"length": "L_d * wavelength", "radius": r, "positionX": "0"}, True, 10
        ),
        _dipole(
            2,
            "Director",
            {"length": "L_dir * wavelength", "radius": r, "positionX": "d_dir * wavelength"},
            False,
            11,
        ),
    ]
    design = _mesh_all(
        {"elements": elements, "variables": variables, "ground_plane": False, "version": 3}
    )
    return {
        "key": "yagi3",
        "name": "Yagi-Uda, 3 elements",
        "description": (
            "Reflector, driven element and director along x, main beam towards +x. Five design "
            "variables (three lengths, two spacings, in wavelengths). Goal: high forward "
            "directivity and front-to-back ratio with a 50 Ω match."
        ),
        "design_state": design,
        "suggested": {
            "frequency": "freq",
            "variables": [
                {"name": "L_r", "lower": 0.40, "upper": 0.60, "start": 0.50},
                {"name": "L_d", "lower": 0.40, "upper": 0.55, "start": 0.47},
                {"name": "L_dir", "lower": 0.35, "upper": 0.50, "start": 0.44},
                {"name": "d_r", "lower": 0.10, "upper": 0.40, "start": None},
                {"name": "d_dir", "lower": 0.10, "upper": 0.40, "start": None},
            ],
            "kpis": [
                {"name": "D_front", "kind": "directivity", "theta": 90, "phi": 0, "unit": "dB"},
                {"name": "FBR", "kind": "front_to_back", "theta": 90, "phi": 0, "unit": "dB"},
                {"name": "Z_re", "kind": "impedance", "element": "element_1", "part": "re"},
                {"name": "Z_im", "kind": "impedance", "element": "element_1", "part": "im"},
            ],
            # Linear penalties keep pulling until the goal is met. (A sigmoid on FBR with
            # its 90 % point at 10 dB is flat below it: the optimiser then gives up on FBR.)
            # DE, 450 evaluations: D 7.6 dBi, FBR 13 dB, Z 50.5 + j4.8 Ohm.
            "cost": [
                {"kpi": "D_front", "transform": "maximize", "weight": 1.0, "params": {}},
                {"kpi": "FBR", "transform": "window", "weight": 0.3, "params": {"lower": 20}},
                {
                    "kpi": "Z_re",
                    "transform": "window",
                    "weight": 0.3,
                    "params": {"lower": 45, "upper": 55},
                },
                {
                    "kpi": "Z_im",
                    "transform": "window",
                    "weight": 0.3,
                    "params": {"lower": -5, "upper": 5},
                },
            ],
            "optimizer": {"algorithm": "de", "settings": {"population": 15}, "seed": 1},
            "stop": {"max_evaluations": 450, "stagnation_iterations": 10},
        },
    }


def array_steering(n: int = 4) -> dict[str, Any]:
    variables = [
        _var("freq", "300e6", "Hz"),
        _var("wavelength", "C_0 / freq", "m"),
        _var("d", "0.5", "λ", "Element spacing"),
        _var("alpha", "0", "deg", "Progressive phase between neighbours"),
    ]
    elements = [
        _dipole(
            k,
            f"Dipole {k + 1}",
            {"length": "0.47 * wavelength", "positionX": f"{k} * d * wavelength"},
            True,
            10,
            phase_expr=f"{k} * alpha",
        )
        for k in range(n)
    ]
    design = _mesh_all(
        {"elements": elements, "variables": variables, "ground_plane": False, "version": 3}
    )
    return {
        "key": "array_steering",
        "name": f"Linear array, {n} dipoles: beam steering",
        "description": (
            f"{n} parallel half-wave dipoles along x, equal amplitudes. Two design variables: "
            "spacing d and progressive phase alpha. Goal: steer the beam 30° off broadside "
            "(phi = 60°). Two variables: the dashboard can show the whole cost landscape. The feed "
            "impedance of dipole 2 changes with the scan angle (mutual coupling)."
        ),
        "design_state": design,
        "suggested": {
            "frequency": "freq",
            "variables": [
                {"name": "d", "lower": 0.2, "upper": 1.0, "start": None},
                {"name": "alpha", "lower": -180.0, "upper": 180.0, "start": None},
            ],
            # No side-lobe KPI here: the pattern of a linear array is symmetric about its
            # axis, so the beam at phi = 60 deg always has a mirror beam at phi = -60 deg.
            "kpis": [
                {"name": "D_target", "kind": "directivity", "theta": 90, "phi": 60, "unit": "dB"},
                {"name": "D_max", "kind": "max_directivity", "unit": "dB"},
                {"name": "Z2_re", "kind": "impedance", "element": "element_1", "part": "re"},
            ],
            "cost": [
                {"kpi": "D_target", "transform": "maximize", "weight": 1.0, "params": {}},
            ],
            "optimizer": {"algorithm": "firefly", "settings": {"population": 12}, "seed": 1},
            "stop": {"max_evaluations": 300},
        },
    }


def array_nonuniform(n: int = 5) -> dict[str, Any]:
    variables = [_var("freq", "300e6", "Hz"), _var("wavelength", "C_0 / freq", "m")]
    for k in range(1, n):
        variables.append(_var(f"s{k}", "0.5", "λ", f"Spacing between dipole {k} and {k + 1}"))
    for k in range(2, n + 1):
        variables.append(_var(f"A{k}", "1", "", f"Feed amplitude of dipole {k} (dipole 1: 1)"))
        variables.append(_var(f"p{k}", "0", "deg", f"Feed phase of dipole {k} (dipole 1: 0)"))
    elements = []
    for k in range(n):
        pos = " + ".join(f"s{i}" for i in range(1, k + 1)) if k else "0"
        exprs = {"length": "0.47 * wavelength", "positionX": f"({pos}) * wavelength"}
        if k:
            exprs["sourceAmplitude"] = f"A{k + 1}"
            exprs["sourcePhase"] = f"p{k + 1}"
        elements.append(_dipole(k, f"Dipole {k + 1}", exprs, True, 10))
    design = _mesh_all(
        {"elements": elements, "variables": variables, "ground_plane": False, "version": 3}
    )
    sugg_vars = [{"name": f"s{k}", "lower": 0.1, "upper": 1.0, "start": None} for k in range(1, n)]
    sugg_vars += [
        {"name": f"A{k}", "lower": 0.05, "upper": 2.0, "start": None} for k in range(2, n + 1)
    ]
    sugg_vars += [
        {"name": f"p{k}", "lower": -180.0, "upper": 180.0, "start": None} for k in range(2, n + 1)
    ]
    return {
        "key": "array_nonuniform",
        "name": f"Linear array, {n} dipoles: spacing, amplitude, phase",
        "description": (
            f"{n} parallel dipoles along x; every spacing, amplitude and phase is a variable "
            f"({3 * (n - 1)} variables). Goal: an end-fire beam towards +x with a beamwidth of "
            "35-50° in the xy-plane and low side lobes. Coupling between the dipoles is included."
        ),
        "design_state": design,
        "suggested": {
            "frequency": "freq",
            "variables": sugg_vars,
            "kpis": [
                {"name": "D_front", "kind": "directivity", "theta": 90, "phi": 0, "unit": "dB"},
                {"name": "BW", "kind": "beamwidth", "theta": 90, "phi": 0, "plane": "theta"},
                {"name": "SLL", "kind": "sidelobe_level", "theta": 90, "phi": 0, "plane": "theta"},
            ],
            "cost": [
                {"kpi": "D_front", "transform": "maximize", "weight": 1.0, "params": {}},
                {
                    "kpi": "BW",
                    "transform": "band",
                    "weight": 4.0,
                    "params": {"lo10": 30, "lo90": 35, "hi90": 50, "hi10": 55},
                },
                {"kpi": "SLL", "transform": "window", "weight": 0.3, "params": {"upper": -10}},
            ],
            "optimizer": {
                "algorithm": "de",
                "settings": {"population": 30, "strategy": "rand1"},
                "seed": 1,
            },
            "stop": {"max_evaluations": 1500, "stagnation_iterations": 15},
        },
    }


TEMPLATES: dict[str, Callable[[], dict[str, Any]]] = {
    "yagi3": yagi3,
    "array_steering": array_steering,
    "array_nonuniform": array_nonuniform,
}


def template_list() -> list[dict[str, str]]:
    out = []
    for key, fn in TEMPLATES.items():
        t = fn()
        out.append({"key": key, "name": t["name"], "description": t["description"]})
    return out
