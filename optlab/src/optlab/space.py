"""Design space: named variables with bounds, optional start values, fixed values.

Algorithms work in the unit cube [0, 1]^d of the *free* variables, so their
parameters (step sizes, attraction, velocities) mean the same for every
problem. The space maps unit points to physical design vectors and back.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass

import numpy as np


@dataclass(frozen=True)
class Variable:
    """One design variable. `start` is optional (random start when None);
    a fixed variable keeps its `start` value and is not optimised."""

    name: str
    lower: float
    upper: float
    start: float | None = None
    fixed: bool = False

    def __post_init__(self):
        if not self.name:
            raise ValueError("variable name must not be empty")
        if self.fixed:
            if self.start is None:
                raise ValueError(f"fixed variable '{self.name}' needs a value (start)")
            return
        if not (np.isfinite(self.lower) and np.isfinite(self.upper)):
            raise ValueError(f"variable '{self.name}': bounds must be finite")
        if not self.lower < self.upper:
            raise ValueError(f"variable '{self.name}': lower bound must be below upper bound")
        if self.start is not None and not self.lower <= self.start <= self.upper:
            raise ValueError(f"variable '{self.name}': start value outside its range")


def reflect(u: np.ndarray) -> np.ndarray:
    """Mirror points back into [0, 1] at the bounds (works for any overshoot)."""
    u = np.mod(u, 2.0)
    return np.where(u > 1.0, 2.0 - u, u)


class DesignSpace:
    def __init__(self, variables: list[Variable]):
        if not variables:
            raise ValueError("at least one design variable is needed")
        names = [v.name for v in variables]
        if len(set(names)) != len(names):
            raise ValueError("duplicate variable names")
        self.variables = list(variables)
        self.free = [i for i, v in enumerate(variables) if not v.fixed]
        if not self.free:
            raise ValueError("all variables are fixed: nothing to optimise")
        self.lower = np.array([variables[i].lower for i in self.free], float)
        self.upper = np.array([variables[i].upper for i in self.free], float)
        self._fixed = np.array([v.start if v.fixed else np.nan for v in variables], float)

    @property
    def dim(self) -> int:
        return len(self.free)

    @property
    def names(self) -> list[str]:
        return [v.name for v in self.variables]

    @property
    def free_names(self) -> list[str]:
        return [self.variables[i].name for i in self.free]

    def to_physical(self, u: np.ndarray) -> np.ndarray:
        """Unit points (n, dim) -> full design vectors (n, n_variables), fixed ones filled in."""
        u = np.atleast_2d(np.asarray(u, float))
        x = np.tile(self._fixed, (len(u), 1))
        x[:, self.free] = self.lower + u * (self.upper - self.lower)
        return x

    def to_unit(self, x: np.ndarray) -> np.ndarray:
        """Full design vectors (n, n_variables) -> unit points of the free variables."""
        x = np.atleast_2d(np.asarray(x, float))
        return (x[:, self.free] - self.lower) / (self.upper - self.lower)

    @property
    def has_start(self) -> bool:
        return any(self.variables[i].start is not None for i in self.free)

    def start_unit(self, rng: np.random.Generator) -> np.ndarray:
        """The start point; free variables without a start value are drawn at random."""
        u = rng.random(self.dim)
        for k, i in enumerate(self.free):
            s = self.variables[i].start
            if s is not None:
                u[k] = (s - self.lower[k]) / (self.upper[k] - self.lower[k])
        return u

    def initial_population(
        self, n: int, rng: np.random.Generator, method: str = "random"
    ) -> np.ndarray:
        """n unit points; the first one is the start point when start values are given."""
        pop = latin_hypercube(n, self.dim, rng) if method == "lhs" else rng.random((n, self.dim))
        if self.has_start:
            pop[0] = self.start_unit(rng)
        return pop

    def to_dict(self) -> dict:
        return {"variables": [asdict(v) for v in self.variables]}

    @classmethod
    def from_dict(cls, d: dict) -> DesignSpace:
        return cls([Variable(**v) for v in d["variables"]])


def latin_hypercube(n: int, dim: int, rng: np.random.Generator) -> np.ndarray:
    """n points, exactly one in each of the n strata of every dimension."""
    strata = np.column_stack([rng.permutation(n) for _ in range(dim)]) if dim else np.empty((n, 0))
    return (strata + rng.random((n, dim))) / n
