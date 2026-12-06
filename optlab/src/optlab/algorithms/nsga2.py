"""NSGA-II (Deb, Pratap, Agarwal, Meyarivan 2002) for several objectives at once.

No scalar cost: every objective is minimised and the result is the Pareto
front (designs where no objective can improve without another getting worse).

    offspring: binary tournament (rank, then crowding distance), simulated binary
               crossover (SBX, eta_c) and polynomial mutation (eta_m, rate 1/d)
    survival:  parents + offspring sorted into non-dominated fronts; whole fronts
               are kept, the last one by largest crowding distance
"""

from __future__ import annotations

import numpy as np

from ..space import latin_hypercube
from .base import Optimizer, Param, finite


def dominates(a: np.ndarray, b: np.ndarray) -> bool:
    return bool(np.all(a <= b) and np.any(a < b))


def non_dominated_sort(F: np.ndarray) -> np.ndarray:
    """Front number (0 = non-dominated) of every row of F (n, m), all minimised."""
    F = np.asarray(F, float)
    n = len(F)
    le = np.all(F[:, None, :] <= F[None, :, :], axis=2)
    lt = np.any(F[:, None, :] < F[None, :, :], axis=2)
    dom = le & lt  # dom[i, j]: i dominates j
    count = dom.sum(axis=0)  # how many dominate j
    rank = np.full(n, -1)
    front = np.flatnonzero(count == 0)
    r = 0
    while front.size:
        rank[front] = r
        count = count - dom[front].sum(axis=0)
        count[rank >= 0] = -1
        front = np.flatnonzero(count == 0)
        r += 1
    return rank


def crowding_distance(F: np.ndarray) -> np.ndarray:
    """Crowding distance within one front (boundary points: infinite)."""
    n, m = F.shape
    d = np.zeros(n)
    if n <= 2:
        return np.full(n, np.inf)
    for k in range(m):
        o = np.argsort(F[:, k], kind="stable")
        span = F[o[-1], k] - F[o[0], k]
        d[o[0]] = d[o[-1]] = np.inf
        if span > 0:
            d[o[1:-1]] += (F[o[2:], k] - F[o[:-2], k]) / span
    return d


class NSGA2(Optimizer):
    key = "nsga2"
    label = "NSGA-II (multi-objective)"
    description = (
        "Evolves a population towards the Pareto front: every cost term is an objective of "
        "its own, and the result is the set of best trade-offs instead of one design."
    )
    multi_objective = True
    params = (
        Param("population", "Population size", 40, "int", 4, 1000, help="Even number"),
        Param("crossover", "Crossover probability", 0.9, "float", 0.0, 1.0),
        Param("eta_c", "SBX distribution index", 15.0, "float", 0.0, 100.0),
        Param("eta_m", "Mutation distribution index", 20.0, "float", 0.0, 100.0),
        Param("init", "Initial sampling", "lhs", "choice", choices=("lhs", "random")),
    )
    _state_attrs = ("pop", "F", "rank", "crowd", "generation")

    def __init__(self, dim, rng, start=None, **kw):
        super().__init__(dim, rng, start, **kw)
        self.settings["population"] += self.settings["population"] % 2
        self.pop: np.ndarray | None = None
        self.F: np.ndarray | None = None
        self.rank: np.ndarray | None = None
        self.crowd: np.ndarray | None = None
        self.generation = 0

    # --- variation -------------------------------------------------------------
    def _tournament(self, n: int) -> np.ndarray:
        a = self.rng.integers(0, len(self.pop), n)
        b = self.rng.integers(0, len(self.pop), n)
        a_wins = (self.rank[a] < self.rank[b]) | (
            (self.rank[a] == self.rank[b]) & (self.crowd[a] > self.crowd[b])
        )
        return np.where(a_wins, a, b)

    def _sbx(self, p1: np.ndarray, p2: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        eta = self.settings["eta_c"]
        c1, c2 = p1.copy(), p2.copy()
        if self.rng.random() > self.settings["crossover"]:
            return c1, c2
        for j in range(self.dim):
            if self.rng.random() > 0.5 or abs(p1[j] - p2[j]) < 1e-14:
                continue
            y1, y2 = min(p1[j], p2[j]), max(p1[j], p2[j])
            u = self.rng.random()

            def betaq(beta: float) -> float:
                alpha = 2.0 - beta ** -(eta + 1)
                if u <= 1.0 / alpha:
                    return (u * alpha) ** (1.0 / (eta + 1))
                return (1.0 / (2.0 - u * alpha)) ** (1.0 / (eta + 1))

            b1 = betaq(1.0 + 2.0 * y1 / (y2 - y1))
            b2 = betaq(1.0 + 2.0 * (1.0 - y2) / (y2 - y1))
            v1 = np.clip(0.5 * ((y1 + y2) - b1 * (y2 - y1)), 0, 1)
            v2 = np.clip(0.5 * ((y1 + y2) + b2 * (y2 - y1)), 0, 1)
            if self.rng.random() <= 0.5:
                v1, v2 = v2, v1
            c1[j], c2[j] = v1, v2
        return c1, c2

    def _mutate(self, y: np.ndarray) -> np.ndarray:
        eta = self.settings["eta_m"]
        y = y.copy()
        p = 1.0 / self.dim
        for j in range(self.dim):
            if self.rng.random() > p:
                continue
            u = self.rng.random()
            mp = 1.0 / (eta + 1)
            if u < 0.5:
                val = 2 * u + (1 - 2 * u) * (1 - y[j]) ** (eta + 1)
                dq = val**mp - 1
            else:
                val = 2 * (1 - u) + 2 * (u - 0.5) * y[j] ** (eta + 1)
                dq = 1 - val**mp
            y[j] = np.clip(y[j] + dq, 0, 1)
        return y

    # --- protocol --------------------------------------------------------------
    def ask(self) -> np.ndarray:
        n = self.settings["population"]
        if self.pop is None:
            init = (
                latin_hypercube(n, self.dim, self.rng)
                if self.settings["init"] == "lhs"
                else self.rng.random((n, self.dim))
            )
            if self.start is not None:
                init[0] = self.start
            return init
        parents = self._tournament(n)
        kids = []
        for i in range(0, n, 2):
            c1, c2 = self._sbx(self.pop[parents[i]], self.pop[parents[i + 1]])
            kids += [self._mutate(c1), self._mutate(c2)]
        return np.array(kids)

    def _rank_and_crowd(self, F: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        rank = non_dominated_sort(F)
        crowd = np.zeros(len(F))
        for r in np.unique(rank):
            idx = np.flatnonzero(rank == r)
            crowd[idx] = crowding_distance(F[idx])
        return rank, crowd

    def tell(self, u, f):
        F = finite(np.atleast_2d(np.asarray(f, float)))
        if F.shape[0] != len(u):
            F = F.T
        u = np.asarray(u, float)
        if self.pop is None:
            self.pop, self.F = u.copy(), F
        else:
            allx, allf = np.vstack([self.pop, u]), np.vstack([self.F, F])
            rank, crowd = self._rank_and_crowd(allf)
            order = np.lexsort((-crowd, rank))[: self.settings["population"]]
            self.pop, self.F = allx[order], allf[order]
        self.rank, self.crowd = self._rank_and_crowd(self.F)
        self.generation += 1

    def population(self):
        return self.pop
