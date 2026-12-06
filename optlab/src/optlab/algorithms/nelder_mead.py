"""Nelder-Mead simplex (Nelder & Mead 1965) as an ask/tell state machine.

A local method: it starts from the start point (random where no start value
is given) and a simplex of d + 1 corners. Each step replaces the worst corner
by reflecting it through the centroid of the others, expanding or contracting
that move, or shrinks the whole simplex towards the best corner.
Coefficients: reflection 1, expansion 2, contraction 0.5, shrink 0.5, or the
dimension-adapted values of Gao & Han (2012). Points are clipped to the space.
"""

from __future__ import annotations

import numpy as np

from .base import Optimizer, Param, finite


class NelderMead(Optimizer):
    key = "nelder_mead"
    label = "Nelder-Mead simplex"
    description = (
        "Local search from the start point with a simplex of d+1 points that reflects, "
        "expands, contracts and shrinks. Needs no gradients; finds the nearest optimum."
    )
    params = (
        Param(
            "step", "Initial step", 0.1, "float", 1e-6, 0.5, help="Simplex size, share of the range"
        ),
        Param("xtol", "Simplex size tolerance", 1e-6, "float", 0.0, 1.0),
        Param("ftol", "Cost spread tolerance", 1e-9, "float", 0.0, None),
        Param(
            "coefficients", "Coefficients", "adaptive", "choice", choices=("adaptive", "standard")
        ),
    )
    _state_attrs = ("simplex", "fs", "phase", "xr", "fr", "pending", "generation")

    def __init__(self, dim, rng, start=None, **kw):
        super().__init__(dim, rng, start, **kw)
        self.simplex: np.ndarray | None = None
        self.fs: np.ndarray | None = None
        self.phase = "init"
        self.xr: np.ndarray | None = None
        self.fr = 0.0
        self.pending: np.ndarray | None = None
        self.generation = 0
        d = dim
        if self.settings["coefficients"] == "adaptive":
            self.c = (1.0, 1 + 2 / d, 0.75 - 1 / (2 * d), 1 - 1 / d)
        else:
            self.c = (1.0, 2.0, 0.5, 0.5)

    def _order(self):
        o = np.argsort(self.fs, kind="stable")
        self.simplex, self.fs = self.simplex[o], self.fs[o]

    def _centroid(self):
        return self.simplex[:-1].mean(axis=0)

    def ask(self) -> np.ndarray:
        if self.phase == "init":
            x0 = self.start if self.start is not None else self.rng.random(self.dim)
            h = self.settings["step"]
            pts = [x0]
            for j in range(self.dim):
                x = x0.copy()
                x[j] = x[j] + h if x[j] + h <= 1 else x[j] - h
                pts.append(x)
            self.pending = np.array(pts)
        elif self.phase == "reflect":
            a = self.c[0]
            c = self._centroid()
            self.pending = np.clip(c + a * (c - self.simplex[-1]), 0, 1)[None]
        elif self.phase == "expand":
            c = self._centroid()
            self.pending = np.clip(c + self.c[1] * (self.xr - c), 0, 1)[None]
        elif self.phase == "contract_out":
            c = self._centroid()
            self.pending = np.clip(c + self.c[2] * (self.xr - c), 0, 1)[None]
        elif self.phase == "contract_in":
            c = self._centroid()
            self.pending = np.clip(c + self.c[2] * (self.simplex[-1] - c), 0, 1)[None]
        elif self.phase == "shrink":
            b = self.simplex[0]
            self.pending = b + self.c[3] * (self.simplex[1:] - b)
        return self.pending.copy()

    def _accept(self, x, f):
        self.simplex[-1], self.fs[-1] = x, f
        self._next()

    def _next(self):
        self._order()
        self.phase = "reflect"

    def tell(self, u, f):
        f = finite(f)
        u = np.asarray(u, float)
        self.generation += 1
        ph = self.phase
        if ph == "init":
            self.simplex, self.fs = u.copy(), f.copy()
            self._next()
        elif ph == "reflect":
            xr, fr = u[0], f[0]
            if fr < self.fs[0]:
                self.xr, self.fr, self.phase = xr, fr, "expand"
            elif fr < self.fs[-2]:
                self._accept(xr, fr)
            elif fr < self.fs[-1]:
                self.xr, self.fr, self.phase = xr, fr, "contract_out"
            else:
                self.xr, self.fr, self.phase = xr, fr, "contract_in"
        elif ph == "expand":
            if f[0] < self.fr:
                self._accept(u[0], f[0])
            else:
                self._accept(self.xr, self.fr)
        elif ph == "contract_out":
            if f[0] <= self.fr:
                self._accept(u[0], f[0])
            else:
                self.phase = "shrink"
        elif ph == "contract_in":
            if f[0] < self.fs[-1]:
                self._accept(u[0], f[0])
            else:
                self.phase = "shrink"
        elif ph == "shrink":
            self.simplex[1:], self.fs[1:] = u, f
            self._next()

    def converged(self):
        if self.simplex is None or self.phase != "reflect":
            return None
        size = float(np.max(np.abs(self.simplex[1:] - self.simplex[0])))
        spread = float(np.max(np.abs(self.fs[1:] - self.fs[0])))
        if size <= self.settings["xtol"] and spread <= self.settings["ftol"]:
            return "simplex converged"
        return None

    def population(self):
        return self.simplex
