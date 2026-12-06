"""A resumable optimisation run: ask -> evaluate -> tell, stopping criteria, best/Pareto tracking.

    run = Run(space, create("de", space.dim, seed=1), StopCriteria(max_evaluations=300))
    reason = run.run(evaluate, budget_seconds=600)      # None: chunk budget used, call again
    state = run.state_dict()                            # JSON-safe; Run.from_state(state) continues

`evaluate(X)` gets physical design vectors (n, n_variables) and returns
(F, extra): F (n,) costs, or (n, m) objectives for a multi-objective
algorithm; `extra` an optional list of per-design dicts (KPIs, ...) that is
handed back in the iteration record.
"""

from __future__ import annotations

import math
import time
from dataclasses import asdict, dataclass
from typing import Any, Callable

import numpy as np

from .algorithms import Optimizer, create, crowding_distance, non_dominated_sort, restore
from .space import DesignSpace
from .state import decode, encode

Evaluate = Callable[[np.ndarray], tuple[np.ndarray, list[dict] | None]]

ARCHIVE_MAX = 300


@dataclass
class StopCriteria:
    max_evaluations: int | None = None
    max_iterations: int | None = None
    max_seconds: float | None = None
    target_cost: float | None = None
    stagnation_iterations: int | None = None
    stagnation_tolerance: float = 1e-6  # relative improvement that still counts
    min_diversity: float | None = None  # population diameter, % of the space diagonal

    def __post_init__(self):
        if (
            not any(
                v is not None
                for v in (
                    self.max_evaluations,
                    self.max_iterations,
                    self.max_seconds,
                    self.target_cost,
                )
            )
            and self.stagnation_iterations is None
            and self.min_diversity is None
        ):
            raise ValueError("give at least one stopping criterion")
        for name in ("max_evaluations", "max_iterations", "stagnation_iterations"):
            v = getattr(self, name)
            if v is not None and v < 1:
                raise ValueError(f"{name} must be at least 1")


def diameter_percent(u: np.ndarray | None) -> float:
    """Largest distance between two points, % of the unit cube's diagonal."""
    if u is None or len(u) < 2:
        return 0.0
    u = np.asarray(u, float)
    d2 = np.sum((u[:, None, :] - u[None, :, :]) ** 2, axis=2)
    return float(np.sqrt(d2.max()) / math.sqrt(u.shape[1]) * 100)


class Run:
    def __init__(self, space: DesignSpace, optimizer: Optimizer, stop: StopCriteria):
        if optimizer.dim != space.dim:
            raise ValueError("optimizer dimension does not match the design space")
        self.space, self.optimizer, self.stop = space, optimizer, stop
        self.iteration = 0
        self.n_eval = 0
        self.elapsed = 0.0
        self.best_cost = math.inf
        self.best_x: np.ndarray | None = None
        self.best_id: int | None = None
        self.best_history: list[float] = []
        self.archive: list[dict] = []  # multi-objective: non-dominated designs so far
        self.stop_reason: str | None = None
        self._step_seconds = 0.0

    @classmethod
    def create(
        cls,
        space: DesignSpace,
        algorithm: str,
        stop: StopCriteria,
        settings: dict[str, Any] | None = None,
        seed: int | None = None,
    ) -> Run:
        """A new run; the start point (given start values, the rest random) seeds the
        first member of a population, or is the start of a local method."""
        rng = np.random.default_rng(seed)
        start = space.start_unit(rng) if space.has_start else None
        child_seed = int(rng.integers(0, 2**63 - 1))
        return cls(space, create(algorithm, space.dim, child_seed, start, **(settings or {})), stop)

    @property
    def multi_objective(self) -> bool:
        return self.optimizer.multi_objective

    # --- one iteration ---------------------------------------------------------
    def step(self, evaluate: Evaluate) -> dict[str, Any]:
        t0 = time.perf_counter()
        u = self.optimizer.ask()
        x = self.space.to_physical(u)
        f, extra = evaluate(x)
        f = np.asarray(f, float)
        if self.multi_objective:
            f = f.reshape(len(u), -1)
        else:
            f = f.reshape(len(u))
        self.optimizer.tell(u, f)
        ids = list(range(self.n_eval, self.n_eval + len(u)))
        self.n_eval += len(u)
        self.iteration += 1
        if self.multi_objective:
            self._update_archive(ids, x, f)
        else:
            ok = np.where(np.isfinite(f), f, math.inf)
            k = int(np.argmin(ok))
            if ok[k] < self.best_cost:
                self.best_cost, self.best_x, self.best_id = float(ok[k]), x[k].copy(), ids[k]
        self.best_history.append(self.best_cost)
        pop = self.optimizer.population()
        record = {
            "iteration": self.iteration,
            "ids": ids,
            "x": x,
            "f": f,
            "extra": extra,
            "best_cost": self.best_cost,
            "best_id": self.best_id,
            "diversity": diameter_percent(pop if pop is not None else u),
        }
        self._step_seconds = time.perf_counter() - t0
        self.elapsed += self._step_seconds
        record["seconds"] = self._step_seconds
        return record

    def _update_archive(self, ids, x, f):
        cand = self.archive + [
            {"id": i, "x": xi.tolist(), "f": fi.tolist()}
            for i, xi, fi in zip(ids, x, f)
            if np.all(np.isfinite(fi))
        ]
        if not cand:
            return
        F = np.array([c["f"] for c in cand])
        front = np.flatnonzero(non_dominated_sort(F) == 0)
        if len(front) > ARCHIVE_MAX:
            cd = crowding_distance(F[front])
            front = front[np.argsort(-cd, kind="stable")[:ARCHIVE_MAX]]
        self.archive = [cand[i] for i in sorted(front, key=lambda i: cand[i]["id"])]

    # --- stopping --------------------------------------------------------------
    def check_stop(self) -> str | None:
        s = self.stop
        if s.max_evaluations is not None and self.n_eval >= s.max_evaluations:
            return "evaluation budget used"
        if s.max_iterations is not None and self.iteration >= s.max_iterations:
            return "iteration limit reached"
        if s.max_seconds is not None and self.elapsed >= s.max_seconds:
            return "time limit reached"
        if not self.multi_objective:
            if s.target_cost is not None and self.best_cost <= s.target_cost:
                return "target cost reached"
            k = s.stagnation_iterations
            if k is not None and len(self.best_history) > k:
                old, new = self.best_history[-k - 1], self.best_history[-1]
                if math.isfinite(old) and old - new <= s.stagnation_tolerance * max(1.0, abs(old)):
                    return f"no improvement in {k} iterations"
        if s.min_diversity is not None and self.iteration > 0:
            if diameter_percent(self.optimizer.population()) < s.min_diversity:
                return "population collapsed"
        return self.optimizer.converged()

    def run(
        self,
        evaluate: Evaluate,
        *,
        budget_seconds: float | None = None,
        on_iteration: Callable[[dict], bool | None] | None = None,
    ) -> str | None:
        """Iterate until a stopping criterion holds (returns the reason, also kept in
        `stop_reason`) or the next iteration would not fit into `budget_seconds`
        (returns None: save the state and continue later). `on_iteration` returning
        False stops the run ("stopped")."""
        t0 = time.perf_counter()
        while True:
            reason = self.check_stop()
            if reason:
                self.stop_reason = reason
                return reason
            if budget_seconds is not None and self.iteration > 0:
                left = budget_seconds - (time.perf_counter() - t0)
                if self._step_seconds * 1.2 > left:
                    return None
            record = self.step(evaluate)
            if on_iteration is not None and on_iteration(record) is False:
                self.stop_reason = "stopped"
                return self.stop_reason

    # --- state -----------------------------------------------------------------
    def state_dict(self) -> dict[str, Any]:
        return {
            "space": self.space.to_dict(),
            "stop": asdict(self.stop),
            "optimizer": self.optimizer.state_dict(),
            "counters": encode(
                {
                    "iteration": self.iteration,
                    "n_eval": self.n_eval,
                    "elapsed": self.elapsed,
                    "best_cost": self.best_cost,
                    "best_x": self.best_x,
                    "best_id": self.best_id,
                    "best_history": self.best_history,
                    "archive": self.archive,
                    "stop_reason": self.stop_reason,
                    "step_seconds": self._step_seconds,
                }
            ),
        }

    @classmethod
    def from_state(cls, state: dict[str, Any]) -> Run:
        run = cls(
            DesignSpace.from_dict(state["space"]),
            restore(state["optimizer"]),
            StopCriteria(**state["stop"]),
        )
        c = decode(state["counters"])
        run.iteration, run.n_eval, run.elapsed = c["iteration"], c["n_eval"], c["elapsed"]
        run.best_cost, run.best_x, run.best_id = c["best_cost"], c["best_x"], c["best_id"]
        run.best_history, run.archive = c["best_history"], c["archive"]
        run.stop_reason, run._step_seconds = c["stop_reason"], c["step_seconds"]
        return run
