"""Optimisation problems: something with named variables that turns values into KPIs.

    PeecProblem       a saved PEEC design (snapshot of a project's design_state)
    BenchmarkProblem  an analytic test function (teaching, tests)

New problem types (e.g. FEM) implement the same three methods.
"""

from __future__ import annotations

import math
from typing import Annotated, Any, Literal, Union

import numpy as np
from pydantic import BaseModel, Field, model_validator

from backend.optimizer.kpis import KpiSpec, compute_kpis
from backend.optimizer.peec_model import BuiltDesign, DesignError, build, evaluate_variables
from optlab import BENCHMARKS


class PeecProblemSpec(BaseModel):
    kind: Literal["peec"] = "peec"
    project_id: str | None = None
    project_name: str = ""
    design: dict[str, Any] = Field(description="The project's design_state (snapshot)")
    frequency: str = Field("freq", description="Expression for the solve frequency [Hz]")
    kpis: list[KpiSpec] = Field(min_length=1, max_length=20)

    @model_validator(mode="after")
    def _check(self):
        names = [k.name for k in self.kpis]
        if len(set(names)) != len(names):
            raise ValueError("KPI names must be unique")
        if not self.design.get("elements"):
            raise ValueError("the design has no elements")
        return self


class BenchmarkProblemSpec(BaseModel):
    kind: Literal["benchmark"] = "benchmark"
    function: str
    dim: int = Field(2, ge=1, le=30)

    @model_validator(mode="after")
    def _check(self):
        b = BENCHMARKS.get(self.function)
        if b is None:
            raise ValueError(f"unknown benchmark '{self.function}'")
        if b.fixed_dim is not None and self.dim != b.fixed_dim:
            raise ValueError(f"{b.label} is defined for {b.fixed_dim} variables")
        return self


ProblemSpec = Annotated[Union[PeecProblemSpec, BenchmarkProblemSpec], Field(discriminator="kind")]


class PeecProblem:
    def __init__(self, spec: PeecProblemSpec):
        self.spec = spec

    def variables(self) -> dict[str, float]:
        """Variable values of the saved design (the nominal design)."""
        return evaluate_variables(self.spec.design.get("variables") or [])

    def kpi_names(self) -> list[str]:
        return [k.name for k in self.spec.kpis]

    def solve(self, values: dict[str, float]) -> tuple[BuiltDesign, Any]:
        from backend.solver.main import solve_multi_request

        built = build(self.spec.design, values, self.spec.frequency)
        return built, solve_multi_request(built.request)

    def evaluate(self, values: dict[str, float]) -> dict[str, float]:
        built, solution = self.solve(values)
        if not solution.converged:
            raise DesignError("the solver did not converge")
        return compute_kpis(self.spec.kpis, built.request, solution)


class BenchmarkProblem:
    def __init__(self, spec: BenchmarkProblemSpec):
        self.spec = spec
        self.bench = BENCHMARKS[spec.function]

    def variables(self) -> dict[str, float]:
        return {
            f"x{i + 1}": 0.5 * (self.bench.lower + self.bench.upper) for i in range(self.spec.dim)
        }

    def kpi_names(self) -> list[str]:
        return list(self.bench.kpis)

    def evaluate(self, values: dict[str, float]) -> dict[str, float]:
        x = np.array([values[f"x{i + 1}"] for i in range(self.spec.dim)], float)
        return {k: float(v) for k, v in self.bench.fn(x).items()}


def make_problem(spec: PeecProblemSpec | BenchmarkProblemSpec) -> PeecProblem | BenchmarkProblem:
    return PeecProblem(spec) if spec.kind == "peec" else BenchmarkProblem(spec)


def finite_or_nan(kpis: dict[str, float]) -> dict[str, float | None]:
    """KPIs for JSON: non-finite values become None."""
    return {k: (v if isinstance(v, float) and math.isfinite(v) else None) for k, v in kpis.items()}
