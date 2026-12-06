"""Ask/tell optimizers with resumable state.

Every algorithm works in the unit cube of the free variables:

    U = opt.ask()          # (n, dim) points to evaluate
    opt.tell(U, F)         # F: (n,) costs, or (n, m) objectives (multi-objective)

Non-finite values (a failed evaluation) count as the worst possible. The
whole mutable state, including the random generator, is in `state_dict()`,
so a run can stop after any tell and continue elsewhere bit for bit.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any, ClassVar

import numpy as np

from ..state import decode, encode, rng_from_state

WORST = 1e300  # stands in for failed (non-finite) evaluations


def finite(f: np.ndarray) -> np.ndarray:
    f = np.asarray(f, float)
    return np.where(np.isfinite(f), f, WORST)


@dataclass(frozen=True)
class Param:
    """An algorithm setting, described for the settings form."""

    name: str
    label: str
    default: float | int | str
    kind: str = "float"  # float | int | choice
    lower: float | None = None
    upper: float | None = None
    choices: tuple[str, ...] = ()
    help: str = ""


class Optimizer:
    key: ClassVar[str]
    label: ClassVar[str]
    description: ClassVar[str]
    multi_objective: ClassVar[bool] = False
    params: ClassVar[tuple[Param, ...]] = ()
    # Attributes saved with the state (besides the settings and the RNG)
    _state_attrs: ClassVar[tuple[str, ...]] = ()

    def __init__(self, dim: int, rng: np.random.Generator, start: np.ndarray | None = None, **kw):
        self.dim = dim
        self.rng = rng
        self.settings = self.resolve(kw)
        self.start = None if start is None else np.asarray(start, float)

    @classmethod
    def resolve(cls, given: dict[str, Any]) -> dict[str, Any]:
        """Defaults + given settings, type-checked and range-checked."""
        known = {p.name: p for p in cls.params}
        unknown = set(given) - set(known)
        if unknown:
            raise ValueError(f"{cls.label}: unknown setting(s) {sorted(unknown)}")
        out: dict[str, Any] = {}
        for p in cls.params:
            v = given.get(p.name, p.default)
            if p.kind == "choice":
                if v not in p.choices:
                    raise ValueError(f"{cls.label}: {p.label} must be one of {p.choices}")
            else:
                v = int(v) if p.kind == "int" else float(v)
                if (p.lower is not None and v < p.lower) or (p.upper is not None and v > p.upper):
                    raise ValueError(f"{cls.label}: {p.label} must be in [{p.lower}, {p.upper}]")
            out[p.name] = v
        return out

    @classmethod
    def describe(cls) -> dict[str, Any]:
        return {
            "key": cls.key,
            "label": cls.label,
            "description": cls.description,
            "multi_objective": cls.multi_objective,
            "params": [asdict(p) for p in cls.params],
        }

    # --- protocol --------------------------------------------------------------
    def ask(self) -> np.ndarray:
        raise NotImplementedError

    def tell(self, u: np.ndarray, f: np.ndarray) -> None:
        raise NotImplementedError

    def converged(self) -> str | None:
        """An algorithm's own reason to stop (e.g. a collapsed simplex)."""
        return None

    def population(self) -> np.ndarray | None:
        """Current population/simplex in the unit cube (for diversity), if any."""
        return None

    # --- state -----------------------------------------------------------------
    def state_dict(self) -> dict[str, Any]:
        return encode(
            {
                "key": self.key,
                "dim": self.dim,
                "settings": self.settings,
                "start": self.start,
                "rng": self.rng.bit_generator.state,
                "attrs": {a: getattr(self, a) for a in self._state_attrs},
            }
        )

    @classmethod
    def from_state(cls, state: dict[str, Any]) -> Optimizer:
        s = decode(state)
        opt = cls(s["dim"], rng_from_state(s["rng"]), start=s["start"], **s["settings"])
        for a, v in s["attrs"].items():
            setattr(opt, a, v)
        return opt
