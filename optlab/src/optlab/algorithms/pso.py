"""Particle swarm optimisation, global-best topology with inertia (Shi & Eberhart 1998).

    v <- w v + c1 r1 (p_best - x) + c2 r2 (g_best - x)      |v_j| <= v_max
    x <- x + v

Defaults are the constriction-equivalent values w = 0.7298, c1 = c2 = 1.49618
(Clerc & Kennedy 2002). Particles leaving the space are mirrored back and
their velocity component is reversed.
"""

from __future__ import annotations

import numpy as np

from ..space import latin_hypercube
from .base import Optimizer, Param, finite


class ParticleSwarm(Optimizer):
    key = "pso"
    label = "Particle swarm"
    description = (
        "Particles fly through the design space, pulled towards their own best point and the "
        "best point of the swarm."
    )
    params = (
        Param("population", "Swarm size", 20, "int", 2, 500),
        Param("w", "Inertia w", 0.7298, "float", 0.0, 1.5),
        Param("c1", "Own best c1", 1.49618, "float", 0.0, 4.0),
        Param("c2", "Swarm best c2", 1.49618, "float", 0.0, 4.0),
        Param(
            "v_max", "Max. velocity", 0.2, "float", 0.01, 1.0, help="Share of the range per step"
        ),
        Param("init", "Initial sampling", "lhs", "choice", choices=("lhs", "random")),
    )
    _state_attrs = ("x", "v", "p_best", "p_fit", "generation")

    def __init__(self, dim, rng, start=None, **kw):
        super().__init__(dim, rng, start, **kw)
        self.x: np.ndarray | None = None
        self.v: np.ndarray | None = None
        self.p_best: np.ndarray | None = None
        self.p_fit: np.ndarray | None = None
        self.generation = 0

    def ask(self) -> np.ndarray:
        s = self.settings
        if self.x is None:
            n = s["population"]
            x = (
                latin_hypercube(n, self.dim, self.rng)
                if s["init"] == "lhs"
                else self.rng.random((n, self.dim))
            )
            if self.start is not None:
                x[0] = self.start
            self.x = x
            self.v = (self.rng.random(x.shape) - 0.5) * s["v_max"]
            return x.copy()
        n, d = self.x.shape
        g = self.p_best[int(np.argmin(self.p_fit))]
        r1, r2 = self.rng.random((n, d)), self.rng.random((n, d))
        v = s["w"] * self.v + s["c1"] * r1 * (self.p_best - self.x) + s["c2"] * r2 * (g - self.x)
        v = np.clip(v, -s["v_max"], s["v_max"])
        x = self.x + v
        low, high = x < 0, x > 1
        x = np.where(low, -x, np.where(high, 2 - x, x))
        v = np.where(low | high, -v, v)
        self.x, self.v = np.clip(x, 0, 1), v
        return self.x.copy()

    def tell(self, u, f):
        f = finite(f)
        if self.p_best is None:
            self.p_best, self.p_fit = np.asarray(u, float).copy(), f
        else:
            better = f < self.p_fit
            self.p_best[better] = u[better]
            self.p_fit[better] = f[better]
        self.generation += 1

    def population(self):
        return self.x
