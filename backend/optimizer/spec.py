"""What a user sets up in the Optimizer Lab, validated as a whole, and the
evaluation that connects a problem, its KPIs and the cost function to optlab."""

from __future__ import annotations

import math
import time
from typing import Any

import numpy as np
from pydantic import BaseModel, Field, model_validator

from backend.optimizer.peec_model import DesignError
from backend.optimizer.problems import ProblemSpec, make_problem
from optlab import ALGORITHMS, CostFunction, DesignSpace, Run, StopCriteria, Term, Variable

MAX_EVALUATIONS = 20_000  # hard cap per run (cost control)


class VariableSpec(BaseModel):
    name: str
    lower: float
    upper: float
    start: float | None = None
    fixed: bool = False


class TermSpec(BaseModel):
    kpi: str
    transform: str = "minimize"
    weight: float = 1.0
    params: dict[str, float | None] = Field(default_factory=dict)
    label: str = ""


class OptimizerSpec(BaseModel):
    algorithm: str = "de"
    settings: dict[str, Any] = Field(default_factory=dict)
    seed: int | None = Field(None, ge=0)


class StopSpec(BaseModel):
    max_evaluations: int | None = Field(500, ge=1, le=MAX_EVALUATIONS)
    max_iterations: int | None = Field(None, ge=1)
    max_seconds: float | None = Field(None, gt=0)
    target_cost: float | None = None
    stagnation_iterations: int | None = Field(None, ge=1)
    stagnation_tolerance: float = Field(1e-6, ge=0)
    min_diversity: float | None = Field(None, gt=0, le=100)


class OptimizationSpec(BaseModel):
    name: str = Field("Optimization", max_length=120)
    problem: ProblemSpec
    variables: list[VariableSpec] = Field(min_length=1, max_length=30)
    cost: list[TermSpec] = Field(min_length=1, max_length=20)
    optimizer: OptimizerSpec = Field(default_factory=OptimizerSpec)
    stop: StopSpec = Field(default_factory=StopSpec)

    @model_validator(mode="after")
    def _check(self):
        problem = make_problem(self.problem)
        known = problem.variables()
        for v in self.variables:
            if v.name not in known:
                raise ValueError(f"unknown variable '{v.name}'")
        kpis = set(problem.kpi_names())
        for t in self.cost:
            if t.kpi not in kpis:
                raise ValueError(f"cost term uses unknown KPI '{t.kpi}'")
        self.design_space()  # bounds, starts, duplicates
        self.cost_function()  # transform parameters
        if self.optimizer.algorithm not in ALGORITHMS:
            raise ValueError(f"unknown algorithm '{self.optimizer.algorithm}'")
        ALGORITHMS[self.optimizer.algorithm].resolve(self.optimizer.settings)
        s = self.stop
        if s.max_evaluations is None:
            raise ValueError("an evaluation budget is required")
        return self

    @property
    def multi_objective(self) -> bool:
        return ALGORITHMS[self.optimizer.algorithm].multi_objective

    def design_space(self) -> DesignSpace:
        return DesignSpace([Variable(**v.model_dump()) for v in self.variables])

    def cost_function(self) -> CostFunction:
        terms = []
        for t in self.cost:
            params = {k: v for k, v in t.params.items() if v is not None}
            terms.append(Term(t.kpi, t.transform, t.weight, params, t.label))
        return CostFunction(terms)

    def stop_criteria(self) -> StopCriteria:
        return StopCriteria(**self.stop.model_dump())

    def new_run(self) -> Run:
        return Run.create(
            self.design_space(),
            self.optimizer.algorithm,
            self.stop_criteria(),
            self.optimizer.settings,
            self.optimizer.seed,
        )


class Evaluator:
    """optlab evaluate(X) for a spec: values -> KPIs -> cost (or term vector).
    Failed designs get cost inf and their error message."""

    def __init__(self, spec: OptimizationSpec):
        self.spec = spec
        self.problem = make_problem(spec.problem)
        self.cost = spec.cost_function()
        self.names = [v.name for v in spec.variables]
        self.multi = spec.multi_objective

    def one(self, values: dict[str, float]) -> dict[str, Any]:
        t0 = time.perf_counter()
        try:
            kpis = self.problem.evaluate(values)
            error = None
        except (DesignError, ValueError, ArithmeticError, np.linalg.LinAlgError) as exc:
            kpis, error = {}, str(exc) or type(exc).__name__
        terms = (
            self.cost.contributions(kpis) if error is None else [math.inf] * len(self.cost.terms)
        )
        return {
            "values": values,
            "kpis": kpis,
            "terms": terms,
            "cost": math.fsum(terms),
            "error": error,
            "seconds": time.perf_counter() - t0,
        }

    def __call__(self, X: np.ndarray):
        results = [self.one(dict(zip(self.names, map(float, row)))) for row in X]
        if self.multi:
            F = np.array([r["terms"] for r in results], float)
        else:
            F = np.array([r["cost"] for r in results], float)
        return F, results
