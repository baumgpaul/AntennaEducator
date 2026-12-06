"""Firefly algorithm (Yang 2008).

Each firefly moves towards every brighter (lower cost) one, attracted by
beta = beta0 exp(-gamma r^2) with r measured in the unit cube, plus a random
step alpha (rand - 0.5) that shrinks by the factor delta every generation:

    x_i <- x_i + beta (x_j - x_i) + alpha (rand - 0.5)

Moves are applied one after another within a generation (a firefly that has
moved attracts others from its new place). The brightest firefly does not
move. Generation 0 evaluates the initial swarm.
"""

from __future__ import annotations

import numpy as np

from ..space import latin_hypercube, reflect
from .base import Optimizer, Param, finite


class Firefly(Optimizer):
    key = "firefly"
    label = "Firefly"
    description = (
        "Swarm method: every firefly flies towards brighter (better) ones; attraction fades "
        "with distance, so the swarm can split up and find several optima."
    )
    params = (
        Param("population", "Swarm size", 15, "int", 2, 500),
        Param("beta0", "Attraction beta0", 1.0, "float", 0.0, 1.0, help="Attraction at distance 0"),
        Param(
            "gamma",
            "Absorption gamma",
            1.0,
            "float",
            0.0,
            1000.0,
            help="Large: attraction only nearby (local search, many groups)",
        ),
        Param("alpha", "Random step alpha", 0.2, "float", 0.0, 1.0, help="Share of the range"),
        Param(
            "delta",
            "Step decay delta",
            0.95,
            "float",
            0.0,
            1.0,
            help="alpha *= delta per generation",
        ),
        Param("init", "Initial sampling", "lhs", "choice", choices=("lhs", "random")),
    )
    _state_attrs = ("pop", "fit", "alpha_now", "generation")

    def __init__(self, dim, rng, start=None, **kw):
        super().__init__(dim, rng, start, **kw)
        self.pop: np.ndarray | None = None
        self.fit: np.ndarray | None = None
        self.alpha_now = float(self.settings["alpha"])
        self.generation = 0

    def ask(self) -> np.ndarray:
        s = self.settings
        if self.pop is None:
            n = s["population"]
            init = (
                latin_hypercube(n, self.dim, self.rng)
                if s["init"] == "lhs"
                else self.rng.random((n, self.dim))
            )
            if self.start is not None:
                init[0] = self.start
            return init
        pop = self.pop.copy()
        n = len(pop)
        for i in range(n):
            for j in range(n):
                if self.fit[j] < self.fit[i]:
                    r2 = float(np.sum((pop[i] - pop[j]) ** 2))
                    beta = s["beta0"] * np.exp(-s["gamma"] * r2)
                    step = self.alpha_now * (self.rng.random(self.dim) - 0.5)
                    pop[i] = reflect(pop[i] + beta * (pop[j] - pop[i]) + step)
        self.alpha_now *= s["delta"]
        return pop

    def tell(self, u, f):
        # The swarm moves as a whole: the evaluated points are the new swarm
        self.pop, self.fit = np.asarray(u, float).copy(), finite(f)
        self.generation += 1

    def population(self):
        return self.pop
