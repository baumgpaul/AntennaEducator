"""optlab: transparent design optimisers for teaching.

Ask/tell algorithms in the unit cube (resumable bit for bit), a design space
with bounds and start values, a KPI-based cost function, stopping criteria
and analytic benchmarks. No web or simulation dependencies.
"""

from .algorithms import ALGORITHMS, Optimizer, catalog, create, restore
from .benchmarks import BENCHMARKS, Benchmark
from .cost import TRANSFORMS, CostFunction, Term, transform
from .runner import Run, StopCriteria, diameter_percent
from .space import DesignSpace, Variable, latin_hypercube, reflect

__all__ = [
    "ALGORITHMS",
    "BENCHMARKS",
    "Benchmark",
    "CostFunction",
    "DesignSpace",
    "Optimizer",
    "Run",
    "StopCriteria",
    "TRANSFORMS",
    "Term",
    "Variable",
    "catalog",
    "create",
    "diameter_percent",
    "latin_hypercube",
    "reflect",
    "restore",
    "transform",
]
