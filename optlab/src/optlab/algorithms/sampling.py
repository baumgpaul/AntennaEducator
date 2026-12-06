"""Sampling: random or Latin hypercube batches.

Not an optimiser in the strict sense, but the honest baseline every optimiser
must beat with the same budget, and a way to look at a design space before
optimising it (each batch is a fresh, space-filling sample).
"""

from __future__ import annotations

import numpy as np

from ..space import latin_hypercube
from .base import Optimizer, Param


class Sampling(Optimizer):
    key = "sampling"
    label = "Random / Latin hypercube sampling"
    description = (
        "Evaluates independent samples of the design space. The baseline for every optimiser, "
        "and a first look at the cost landscape."
    )
    params = (
        Param("batch", "Samples per iteration", 20, "int", 1, 1000),
        Param("method", "Method", "lhs", "choice", choices=("lhs", "random")),
    )
    _state_attrs = ("last", "generation")

    def __init__(self, dim, rng, start=None, **kw):
        super().__init__(dim, rng, start, **kw)
        self.last: np.ndarray | None = None
        self.generation = 0

    def ask(self) -> np.ndarray:
        n = self.settings["batch"]
        if self.settings["method"] == "lhs":
            u = latin_hypercube(n, self.dim, self.rng)
        else:
            u = self.rng.random((n, self.dim))
        if self.generation == 0 and self.start is not None:
            u[0] = self.start
        return u

    def tell(self, u, f):
        self.last = np.asarray(u, float).copy()
        self.generation += 1

    def population(self):
        return self.last
