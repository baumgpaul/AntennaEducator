"""Differential evolution (Storn & Price 1997), DE/best/1/bin and DE/rand/1/bin.

Generation 0 evaluates the initial population. Each later generation builds
one trial vector per member

    mutation   v = x_base + F (x_r1 - x_r2)       base = best (best/1) or x_r0 (rand/1)
    crossover  u_j = v_j if rand < CR or j = j_rand, else x_j
    selection  x <- u if f(u) <= f(x)

and mirrors trial vectors that leave the space back into it.
"""

from __future__ import annotations

import numpy as np

from ..space import reflect
from .base import Optimizer, Param, finite


class DifferentialEvolution(Optimizer):
    key = "de"
    label = "Differential evolution"
    description = (
        "Population-based global search. Each member is challenged by a trial vector built "
        "from differences of other members; the better one survives."
    )
    params = (
        Param("population", "Population size", 15, "int", 4, 500, help="Members per generation"),
        Param(
            "F", "Mutation factor F", 0.5, "float", 0.0, 2.0, help="Scale of the difference vector"
        ),
        Param(
            "CR", "Crossover rate CR", 0.9, "float", 0.0, 1.0, help="Share of genes from the mutant"
        ),
        Param(
            "strategy",
            "Strategy",
            "best1",
            "choice",
            choices=("best1", "rand1"),
            help="best/1 converges fast; rand/1 explores more",
        ),
        Param("init", "Initial sampling", "lhs", "choice", choices=("lhs", "random")),
    )
    _state_attrs = ("pop", "fit", "trial", "generation")

    def __init__(self, dim, rng, start=None, **kw):
        super().__init__(dim, rng, start, **kw)
        self.pop: np.ndarray | None = None
        self.fit: np.ndarray | None = None
        self.trial: np.ndarray | None = None
        self.generation = 0

    def _initial(self) -> np.ndarray:
        from ..space import latin_hypercube

        n = self.settings["population"]
        pop = (
            latin_hypercube(n, self.dim, self.rng)
            if self.settings["init"] == "lhs"
            else self.rng.random((n, self.dim))
        )
        if self.start is not None:
            pop[0] = self.start
        return pop

    def ask(self) -> np.ndarray:
        if self.pop is None:
            self.trial = self._initial()
            return self.trial.copy()
        n, d = self.pop.shape
        s = self.settings
        best = self.pop[int(np.argmin(self.fit))]
        # three distinct partners per member, all different from the member
        idx = np.array(
            [self.rng.choice(np.delete(np.arange(n), i), 3, replace=False) for i in range(n)]
        )
        base = np.broadcast_to(best, (n, d)) if s["strategy"] == "best1" else self.pop[idx[:, 2]]
        v = base + s["F"] * (self.pop[idx[:, 0]] - self.pop[idx[:, 1]])
        cross = self.rng.random((n, d)) < s["CR"]
        cross[np.arange(n), self.rng.integers(0, d, n)] = True
        self.trial = reflect(np.where(cross, v, self.pop))
        return self.trial.copy()

    def tell(self, u, f):
        f = finite(f)
        if self.pop is None:
            self.pop, self.fit = np.asarray(u, float).copy(), f
        else:
            better = f <= self.fit
            self.pop[better] = u[better]
            self.fit[better] = f[better]
        self.generation += 1

    def population(self):
        return self.pop
