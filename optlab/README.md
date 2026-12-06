# optlab

Transparent design optimisers for teaching, used by the Optimizer Lab (experimental).
No web or simulation dependencies: a problem is any function from design vectors to
costs (or objective vectors).

```sh
pip install -e "optlab[dev]"
pytest optlab/tests
```

## Pieces

| Module | What |
|---|---|
| `space` | `Variable(name, lower, upper, start=None, fixed=False)`, `DesignSpace`: maps the unit cube of the free variables to design vectors; partial start values (the rest random) |
| `algorithms` | ask/tell optimisers in the unit cube: differential evolution (best/1, rand/1), Firefly, particle swarm, Nelder–Mead, random/Latin-hypercube sampling, NSGA-II (multi-objective) |
| `cost` | cost = Σ wₖ·Tₖ(KPIₖ) with transforms minimize, maximize, target, window, sigmoid (10 %/90 % points), band |
| `runner` | `Run`: ask → evaluate → tell, stopping criteria, best design / Pareto archive, chunked execution and JSON state |
| `benchmarks` | sphere, Rosenbrock, Rastrigin, Ackley, Himmelblau (4 minima), ZDT1 (two objectives) |

```python
from optlab import DesignSpace, Variable, Run, StopCriteria, BENCHMARKS

space = DesignSpace([Variable("x", -2, 2, start=-1.2), Variable("y", -2, 2)])
run = Run.create(space, "de", StopCriteria(max_evaluations=2000), {"strategy": "rand1"}, seed=1)

def evaluate(X):                       # X: (n, 2) designs
    kpis = [BENCHMARKS["rosenbrock"].fn(x) for x in X]
    return [k["f"] for k in kpis], kpis

reason = run.run(evaluate, budget_seconds=600)   # None = paused: save run.state_dict(), continue later
print(reason, run.best_cost, run.best_x)
```

## Resuming

`Run.state_dict()` is JSON-safe (arrays, ±inf/NaN and the random generator state are
encoded). A run that is stopped after any iteration and restored with `Run.from_state`
continues **bit for bit** like an uninterrupted run (tested for every algorithm). The
service uses this to run long optimisations as a chain of short worker invocations.

## Conventions

- All algorithms see the unit cube [0, 1]^d, so their settings (step sizes, attraction,
  velocity limits) mean the same for every problem. Points leaving it are mirrored back
  (Nelder–Mead clips).
- A failed evaluation (NaN/inf) counts as the worst possible and never becomes the best.
- Population methods put the start point (if any start value is given) as the first member;
  Nelder–Mead starts its simplex there.
- Stopping criteria are all optional, at least one is required: evaluations, iterations,
  computing time, target cost, stagnation (relative improvement over k iterations),
  population diameter, plus an algorithm's own criterion (collapsed simplex). Whole
  generations are evaluated, so an evaluation budget can be exceeded by less than one generation.
