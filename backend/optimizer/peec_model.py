"""Rebuild a saved PEEC design for other variable values, on the server.

A design is the project's `design_state` ({elements, variables, ground_plane})
exactly as the designer saves it. For a set of variable values this module
does what the designer does when a variable changes (designSlice
`remeshElementExpressions` + `multiAntennaBuilder.convertElementToAntennaInput`):

1. evaluate the variables in order, given values overriding their expressions
2. for every element with expressions: put the resolved values into its stored
   config, send the same request the designer would send to the preprocessor
   (same request models, same build functions), take the new mesh, sources and
   position
3. apply source excitation expressions (amplitude, phase in degrees)
4. convert the elements into the solver's multi-antenna request

Elements without expressions keep their stored mesh.
"""

from __future__ import annotations

import cmath
import copy
import math
from dataclasses import dataclass
from typing import Any

from backend.common.utils.expressions import BUILTIN_CONSTANTS, evaluate_expression
from backend.preprocessor.schemas import DipoleRequest, LoopRequest, RodRequest
from backend.preprocessor.service import build_dipole, build_loop, build_rod
from backend.solver.schemas import AntennaInput, MultiAntennaRequest, SolverConfiguration

# Expression key -> config key, as in the designer (designSlice EXPR_TO_CONFIG_KEY)
EXPR_TO_CONFIG_KEY: dict[str, dict[str, str]] = {
    "dipole": {
        "length": "length",
        "radius": "wire_radius",
        "gap": "gap",
        "segments": "segments",
        **{k: k for k in ("positionX", "positionY", "positionZ")},
        **{k: k for k in ("orientationX", "orientationY", "orientationZ")},
    },
    "loop": {
        "radius": "radius",
        "wireRadius": "wire_radius",
        "feedGap": "gap",
        "segments": "segments",
        **{k: k for k in ("positionX", "positionY", "positionZ")},
        **{k: k for k in ("normalX", "normalY", "normalZ")},
    },
    "rod": {
        "radius": "wire_radius",
        "segments": "segments",
        **{k: k for k in ("start_x", "start_y", "start_z", "end_x", "end_y", "end_z")},
    },
}
# Excitation of an element's sources (no re-mesh): magnitude and phase in degrees
SOURCE_EXPR_KEYS = ("sourceAmplitude", "sourcePhase")


class DesignError(ValueError):
    """The design cannot be built for these values (shown to the user)."""


def _short(exc: Exception) -> str:
    """One line per problem ("length: Input should be greater than 0")."""
    from pydantic import ValidationError

    if isinstance(exc, ValidationError):
        return "; ".join(
            f"{'.'.join(str(p) for p in e['loc'])}: {e['msg']}" if e["loc"] else e["msg"]
            for e in exc.errors()
        )
    return str(exc)


def evaluate_variables(
    variables: list[dict[str, Any]], overrides: dict[str, float] | None = None
) -> dict[str, float]:
    """Variables in order; overridden ones take the given value. Like the designer's
    buildOverriddenContext, a variable that fails to evaluate is left out."""
    overrides = overrides or {}
    ctx: dict[str, float] = {}
    for v in variables:
        name = v["name"]
        if name in overrides:
            ctx[name] = float(overrides[name])
            continue
        try:
            ctx[name] = evaluate_expression(v["expression"], {**BUILTIN_CONSTANTS, **ctx})
        except Exception:  # noqa: BLE001 - same as the designer: skip
            pass
    return ctx


def resolve_expressions(expressions: dict[str, str], ctx: dict[str, float]) -> dict[str, float]:
    out: dict[str, float] = {}
    for key, expr in expressions.items():
        try:
            out[key] = evaluate_expression(expr, {**BUILTIN_CONSTANTS, **ctx})
        except Exception:  # noqa: BLE001 - unresolved keys keep the stored value
            pass
    return out


def _round(x: float) -> int:
    return int(math.floor(x + 0.5))  # JavaScript Math.round


def _get(d: dict, key: str, default: Any) -> Any:
    v = d.get(key)
    return default if v is None else v


def _complex(amp: Any) -> complex:
    if isinstance(amp, dict) and "real" in amp:
        return complex(float(amp["real"]), float(amp.get("imag", 0.0)))
    if isinstance(amp, (int, float)):
        return complex(amp)
    if isinstance(amp, str):
        try:
            return complex(amp.replace(" ", "").replace("i", "j"))
        except ValueError:
            try:
                return complex(float(amp))
            except ValueError:
                return 1.0 + 0j
    return 1.0 + 0j


def normalize_source(source: dict | None) -> dict | None:
    """The designer's normalizeSourceForPreprocessor: amplitude as {real, imag}."""
    if not source:
        return None
    amp = source.get("amplitude")
    if isinstance(amp, (int, float)):
        amp = {"real": float(amp), "imag": 0.0}
    elif isinstance(amp, str):
        try:
            amp = {"real": float(amp), "imag": 0.0}
        except ValueError:
            amp = {"real": 1.0, "imag": 0.0}
    elif not (isinstance(amp, dict) and "real" in amp and "imag" in amp):
        amp = {"real": 1.0, "imag": 0.0}
    return {**source, "amplitude": amp}


def _drop_none(d: dict) -> dict:
    return {k: v for k, v in d.items() if v is not None}


def _params(element: dict) -> dict:
    cfg = element.get("config") or {}
    return cfg.get("parameters") or cfg


def rebuild_element(element: dict, resolved: dict[str, float]) -> dict:
    """A copy of the element re-meshed with the resolved expression values."""
    el = copy.deepcopy(element)
    kind = el.get("type") or ""
    params = _params(el)
    mapping = EXPR_TO_CONFIG_KEY.get(kind, {})
    up = dict(params)
    for key, value in resolved.items():
        if key in mapping:
            up[mapping[key]] = value
    sources = el.get("sources") or []
    source = normalize_source(sources[0]) if sources else None
    position = None
    try:
        if kind == "dipole":
            pos = params.get("center_position") or [0, 0, 0]
            ori = params.get("orientation") or [0, 0, 1]
            dipole_req = DipoleRequest.model_validate(
                _drop_none(
                    {
                        "length": up.get("length"),
                        "wire_radius": up.get("wire_radius"),
                        "gap": up.get("gap"),
                        "segments": _round(_get(up, "segments", params.get("segments"))),
                        "center_position": [0, 0, 0],
                        "orientation": [
                            _get(up, "orientationX", ori[0]),
                            _get(up, "orientationY", ori[1]),
                            _get(up, "orientationZ", ori[2]),
                        ],
                        "source": source,
                    }
                )
            )
            built, mesh = build_dipole(dipole_req)
            position = [
                _get(up, "positionX", pos[0]),
                _get(up, "positionY", pos[1]),
                _get(up, "positionZ", pos[2]),
            ]
        elif kind == "loop":
            pos = params.get("center_position") or [0, 0, 0]
            nrm = params.get("normal_vector") or [0, 0, 1]
            loop_req = LoopRequest.model_validate(
                _drop_none(
                    {
                        **up,
                        "segments": _round(_get(up, "segments", params.get("segments"))),
                        "center_position": [0, 0, 0],
                        "normal_vector": [
                            _get(up, "normalX", nrm[0]),
                            _get(up, "normalY", nrm[1]),
                            _get(up, "normalZ", nrm[2]),
                        ],
                        "source": source,
                    }
                )
            )
            built, mesh = build_loop(loop_req)
            position = [
                _get(up, "positionX", pos[0]),
                _get(up, "positionY", pos[1]),
                _get(up, "positionZ", pos[2]),
            ]
        elif kind == "rod":
            sp = params.get("start_point") or [0, 0, 0]
            ep = params.get("end_point") or [0, 0, 0]
            s = [_get(up, "start_x", sp[0]), _get(up, "start_y", sp[1]), _get(up, "start_z", sp[2])]
            e = [_get(up, "end_x", ep[0]), _get(up, "end_y", ep[1]), _get(up, "end_z", ep[2])]
            d = [e[i] - s[i] for i in range(3)]
            length = math.sqrt(sum(c * c for c in d))
            direction = [c / length for c in d] if length > 0 else [0, 0, 1]
            rod_req = RodRequest.model_validate(
                _drop_none(
                    {
                        "length": length,
                        "base_position": s,
                        "direction": direction,
                        "wire_radius": _get(up, "wire_radius", params.get("wire_radius")),
                        "segments": _round(_get(up, "segments", params.get("segments"))),
                        "source": source,
                    }
                )
            )
            built, mesh = build_rod(rod_req)
            up["start_point"], up["end_point"] = s, e
        else:
            return el  # custom elements have no expression-driven geometry
    except ValueError as exc:  # pydantic validation errors are ValueErrors too
        raise DesignError(f"{el.get('name', kind)}: {_short(exc)}") from exc

    el["mesh"] = mesh.model_dump(mode="json")
    target = el.setdefault("config", {})
    target = target.get("parameters") or target
    target.update(up)
    new_sources = built.model_dump(mode="json")["sources"]
    if new_sources:
        el["sources"] = new_sources
    if position is not None:
        el["position"] = position
    return el


def apply_source_expressions(element: dict, resolved: dict[str, float]) -> None:
    """Set the excitation of the element's sources to A e^(j phase): the first
    source gets that phasor, the others keep their ratio to it (a balanced pair
    stays balanced)."""
    if not any(k in resolved for k in SOURCE_EXPR_KEYS):
        return
    sources = element.get("sources") or []
    if not sources:
        return
    first = _complex(sources[0].get("amplitude"))
    magnitude = resolved.get("sourceAmplitude", abs(first))
    phase = resolved.get("sourcePhase", math.degrees(cmath.phase(first)) if first else 0.0)
    target = magnitude * cmath.exp(1j * math.radians(phase))
    for s in sources:
        ratio = _complex(s.get("amplitude")) / first if first != 0 else 1.0
        z = target * ratio
        s["amplitude"] = {"real": z.real, "imag": z.imag}


def _active(element: dict) -> bool:
    mesh = element.get("mesh") or {}
    return (
        element.get("visible", True)
        and not element.get("locked", False)
        and bool(mesh.get("nodes"))
        and bool(mesh.get("edges"))
    )


def to_antenna_input(element: dict) -> dict:
    """The designer's convertElementToAntennaInput."""
    mesh = element["mesh"]
    px, py, pz = element.get("position") or [0, 0, 0]
    voltage, current = [], []
    for s in element.get("sources") or []:
        if s.get("type") == "voltage":
            if s.get("node_start") == 0 and s.get("node_end") == 0:
                continue
            voltage.append(
                {
                    "node_start": s.get("node_start"),
                    "node_end": s.get("node_end"),
                    "value": _complex(s.get("amplitude")),
                    "R": s.get("series_R") or 0.0,
                    "L": s.get("series_L") or 0.0,
                    "C_inv": s.get("series_C_inv") or 0.0,
                }
            )
        elif s.get("type") == "current":
            if s.get("node_start") == 0:
                continue
            cs = {"node": s.get("node_start"), "value": _complex(s.get("amplitude"))}
            if s.get("node_end") is not None:
                cs["node_end"] = s["node_end"]
            current.append(cs)
    loads = [
        {
            "node_start": le["node_start"],
            "node_end": le["node_end"],
            "R": le.get("R") or 0.0,
            "L": le.get("L") or 0.0,
            "C_inv": le.get("C_inv") or 0.0,
        }
        for le in element.get("lumped_elements") or []
    ]
    return {
        "antenna_id": element["id"],
        "nodes": [[n[0] + px, n[1] + py, n[2] + pz] for n in mesh["nodes"]],
        "edges": mesh["edges"],
        "radii": mesh["radii"],
        "voltage_sources": voltage,
        "current_sources": current,
        "loads": loads,
    }


@dataclass
class BuiltDesign:
    request: MultiAntennaRequest
    elements: list[dict]  # the rebuilt, active elements (same order as request.antennas)
    variables: dict[str, float]


def build(
    design: dict[str, Any],
    values: dict[str, float],
    frequency: str = "freq",
    solver: dict[str, Any] | None = None,
) -> BuiltDesign:
    """The solver request for the design with `values` for some of its variables.
    `frequency` is an expression (usually the variable `freq`)."""
    ctx = evaluate_variables(design.get("variables") or [], values)
    elements = []
    for el in design.get("elements") or []:
        if not el.get("visible", True) or el.get("locked", False):
            continue
        exprs = el.get("expressions") or {}
        if exprs:
            resolved = resolve_expressions(exprs, ctx)
            geometry = {k: v for k, v in resolved.items() if k not in SOURCE_EXPR_KEYS}
            if geometry:
                el = rebuild_element(el, geometry)
            else:
                el = copy.deepcopy(el)
            apply_source_expressions(el, resolved)
        if _active(el):
            elements.append(el)
    if not elements:
        raise DesignError("The design has no visible element with a mesh")
    try:
        f = evaluate_expression(frequency, {**BUILTIN_CONSTANTS, **ctx})
    except Exception as exc:  # noqa: BLE001
        raise DesignError(f"Frequency '{frequency}' cannot be evaluated: {exc}") from exc
    if not (f > 0 and math.isfinite(f)):
        raise DesignError(f"Frequency must be positive, got {f}")
    config = SolverConfiguration(
        **{**(solver or {}), "ground_plane": bool(design.get("ground_plane"))}
    )
    try:
        request = MultiAntennaRequest(
            frequency=f,
            antennas=[AntennaInput(**to_antenna_input(el)) for el in elements],
            config=config,
        )
    except ValueError as exc:
        raise DesignError(_short(exc)) from exc
    return BuiltDesign(request, elements, ctx)
