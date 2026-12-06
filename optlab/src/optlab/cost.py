"""Scalar cost from KPIs: a weighted sum of transformed KPI values.

    cost = sum_k  w_k * T_k(kpi_k)          (minimised)

Transforms T (each 0 or small where the KPI is good):

    minimize   x
    maximize   -x
    target     |x - t|^p                    p = 1 or 2
    window     0 inside [lo, hi], else the distance to the window (one side may be open)
    sigmoid    1 / (1 + exp(-a (x - c)))    0.1 at x10, 0.9 at x90 (x10 > x90: larger is better)
    band       2 - s_lo(x) - s_hi(x)        ~0 inside the band, ~1 outside; soft edges given by
               the 10 %/90 % points of each side (lo10 < lo90 <= hi90 < hi10)

Saturating transforms (sigmoid, band) keep one bad KPI from dominating the
sum; linear ones keep pulling until the goal is met. For multi-objective
optimisers each term is an objective of its own.
"""

from __future__ import annotations

import math
from dataclasses import asdict, dataclass, field
from typing import Mapping

LN9 = math.log(9.0)


def _sigmoid(x: float, x10: float, x90: float) -> float:
    if x10 == x90:
        raise ValueError("sigmoid: the 10 % and 90 % points must differ")
    c = 0.5 * (x10 + x90)
    a = 2.0 * LN9 / (x90 - x10)
    z = -a * (x - c)
    if z > 700:
        return 0.0
    return 1.0 / (1.0 + math.exp(z))


def transform(kind: str, x: float, p: Mapping[str, float]) -> float:
    if kind == "minimize":
        return x
    if kind == "maximize":
        return -x
    if kind == "target":
        return abs(x - p["target"]) ** p.get("power", 1)
    if kind == "window":
        lo, hi = p.get("lower"), p.get("upper")
        if lo is not None and x < lo:
            return lo - x
        if hi is not None and x > hi:
            return x - hi
        return 0.0
    if kind == "sigmoid":
        return _sigmoid(x, p["x10"], p["x90"])
    if kind == "band":
        s_lo = _sigmoid(x, p["lo10"], p["lo90"])
        s_hi = _sigmoid(x, p["hi10"], p["hi90"])
        return 2.0 - s_lo - s_hi
    raise ValueError(f"unknown transform '{kind}'")


TRANSFORMS = {
    "minimize": (),
    "maximize": (),
    "target": ("target", "power"),
    "window": ("lower", "upper"),
    "sigmoid": ("x10", "x90"),
    "band": ("lo10", "lo90", "hi90", "hi10"),
}


@dataclass
class Term:
    kpi: str
    transform: str = "minimize"
    weight: float = 1.0
    params: dict = field(default_factory=dict)
    label: str = ""

    def __post_init__(self):
        if self.transform not in TRANSFORMS:
            raise ValueError(f"unknown transform '{self.transform}'")
        if not math.isfinite(self.weight) or self.weight < 0:
            raise ValueError("term weight must be a finite number >= 0")
        t, p = self.transform, self.params
        missing = [k for k in TRANSFORMS[t] if k not in p and k not in ("power", "lower", "upper")]
        if missing:
            raise ValueError(f"{t}: missing parameter(s) {missing}")
        if t == "window" and p.get("lower") is None and p.get("upper") is None:
            raise ValueError("window: give a lower or an upper limit (or both)")
        if (
            t == "window"
            and None not in (p.get("lower"), p.get("upper"))
            and p["lower"] > p["upper"]
        ):
            raise ValueError("window: lower limit above upper limit")
        if t == "band" and not (p["lo10"] < p["lo90"] <= p["hi90"] < p["hi10"]):
            raise ValueError("band: need lo10 < lo90 <= hi90 < hi10")
        if t == "target" and p.get("power", 1) not in (1, 2):
            raise ValueError("target: power must be 1 or 2")

    def value(self, kpis: Mapping[str, float]) -> float:
        x = kpis.get(self.kpi)
        if x is None or not math.isfinite(x):
            return math.inf
        return self.weight * transform(self.transform, float(x), self.params)


@dataclass
class CostFunction:
    terms: list[Term]

    def __post_init__(self):
        if not self.terms:
            raise ValueError("the cost function needs at least one term")

    @property
    def kpis(self) -> list[str]:
        return sorted({t.kpi for t in self.terms})

    def contributions(self, kpis: Mapping[str, float]) -> list[float]:
        return [t.value(kpis) for t in self.terms]

    def __call__(self, kpis: Mapping[str, float]) -> float:
        return math.fsum(self.contributions(kpis))

    def to_dict(self) -> dict:
        return {"terms": [asdict(t) for t in self.terms]}

    @classmethod
    def from_dict(cls, d: dict) -> CostFunction:
        return cls([Term(**t) for t in d["terms"]])
