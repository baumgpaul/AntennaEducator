"""Optimizer Lab API (solver service, /api/optimizer). Admin-only preview.

Off unless ENABLE_OPTIMIZER=true (Terraform enable_optimizer): every route is 404.
"""

from __future__ import annotations

import json
import time
from typing import Any

import numpy as np
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from backend.common.auth.dependencies import get_current_user
from backend.common.auth.identity import UserIdentity
from backend.common.auth.token_dependency import TokenCheckResult, require_simulation_tokens
from backend.optimizer import kpis as kpi_module
from backend.optimizer import runs as R
from backend.optimizer.peec_model import DesignError, build
from backend.optimizer.spec import MAX_EVALUATIONS, Evaluator, OptimizationSpec
from backend.optimizer.templates import TEMPLATES, template_list
from optlab import BENCHMARKS, TRANSFORMS, catalog

router = APIRouter(prefix="/optimizer", tags=["Optimizer (preview)"])


def optimizer_admin(user: UserIdentity = Depends(get_current_user)) -> UserIdentity:
    if not R.optimizer_enabled():
        raise HTTPException(status_code=404, detail="The optimizer is not enabled")
    if not user.is_admin:
        raise HTTPException(status_code=403, detail="The Optimizer Lab is a preview for admins")
    return user


TRANSFORM_HELP = {
    "minimize": ("Minimize", "w * x"),
    "maximize": ("Maximize", "-w * x"),
    "target": ("Target value", "w * |x - target|^power (power 1 or 2)"),
    "window": ("Stay in a window", "w * distance outside [lower, upper] (one side may be open)"),
    "sigmoid": ("Soft threshold", "w * smooth step: 0.1 at x10, 0.9 at x90"),
    "band": ("Soft band", "w * (2 - rising edge lo10->lo90 - falling edge hi90->hi10)"),
}


@router.get("/catalog", summary="Algorithms, KPI kinds, cost transforms, problems")
async def get_catalog(_: UserIdentity = Depends(optimizer_admin)):
    return R.clean(
        {
            "algorithms": catalog(),
            "kpis": kpi_module.catalog(),
            "transforms": [
                {
                    "key": k,
                    "label": TRANSFORM_HELP.get(k, (k, ""))[0],
                    "formula": TRANSFORM_HELP.get(k, (k, ""))[1],
                    "params": list(params),
                }
                for k, params in TRANSFORMS.items()
            ],
            "benchmarks": [
                {
                    "key": b.key,
                    "label": b.label,
                    "description": b.description,
                    "lower": b.lower,
                    "upper": b.upper,
                    "kpis": list(b.kpis),
                    "fixed_dim": b.fixed_dim,
                }
                for b in BENCHMARKS.values()
            ],
            "templates": template_list(),
            "limits": {
                "max_evaluations": MAX_EVALUATIONS,
                "max_active_runs": R.MAX_ACTIVE_RUNS,
                "async": bool(R.queue_url()),
            },
        }
    )


@router.get("/templates/{key}", summary="A template design with its suggested setup")
async def get_template(key: str, _: UserIdentity = Depends(optimizer_admin)):
    fn = TEMPLATES.get(key)
    if fn is None:
        raise HTTPException(status_code=404, detail="Unknown template")
    return fn()


class EvaluateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    spec: dict[str, Any]
    values: dict[str, float] = Field(default_factory=dict)


def _spec(data: dict[str, Any]) -> OptimizationSpec:
    try:
        return OptimizationSpec.model_validate(data)
    except ValidationError as exc:
        reasons = "; ".join(
            f"{'.'.join(str(p) for p in e['loc'])}: {e['msg']}" for e in exc.errors()[:5]
        )
        raise HTTPException(status_code=422, detail=reasons)


@router.post("/evaluate", summary="Evaluate one design: KPIs, cost terms, cost")
async def evaluate(
    body: EvaluateRequest,
    _: UserIdentity = Depends(optimizer_admin),
    tokens: TokenCheckResult = Depends(require_simulation_tokens("optimizer/evaluate")),
):
    spec = _spec(body.spec)
    return R.clean(Evaluator(spec).one(dict(body.values)))


class SolutionRequest(EvaluateRequest):
    pass


# xy: angle = phi from +x; xz / yz: angle = theta from +z towards +x / +y, then
# on around over -x / -y (360 values each)
PATTERN_CUTS = {"xy": (90.0, 0.0, "theta"), "xz": (0.0, 0.0, "phi"), "yz": (0.0, 90.0, "phi")}


@router.post("/solution", summary="Rebuild and solve one design (PEEC): meshes, currents, KPIs")
async def solution(
    body: SolutionRequest,
    _: UserIdentity = Depends(optimizer_admin),
    tokens: TokenCheckResult = Depends(require_simulation_tokens("optimizer/solution")),
):
    from backend.solver.main import solve_multi_request

    spec = _spec(body.spec)
    if spec.problem.kind != "peec":
        raise HTTPException(status_code=422, detail="Only PEEC problems have a field solution")
    t0 = time.perf_counter()
    try:
        built = build(spec.problem.design, dict(body.values), spec.problem.frequency)
    except DesignError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    sol = solve_multi_request(built.request)
    k = kpi_module.compute_kpis(spec.problem.kpis, built.request, sol)
    terms = spec.cost_function().contributions(k)
    field = kpi_module._Field(built.request, sol)
    patterns = {}  # directivity [dBi] on three great circles, 1 deg steps
    for key, (theta, phi, plane) in PATTERN_CUTS.items():
        _angles, d, _start = field.cut(theta, phi, plane)
        patterns[key] = (10 * np.log10(np.maximum(d, 1e-4))).round(3).tolist()
    design = dict(spec.problem.design)
    design["elements"] = built.elements
    return R.clean(
        {
            "values": built.variables,
            "frequency": built.request.frequency,
            "design_state": design,
            "request": json.loads(built.request.model_dump_json()),
            "solution": json.loads(sol.model_dump_json()),
            "kpis": k,
            "patterns": patterns,
            "terms": terms,
            "cost": sum(terms),
            "seconds": time.perf_counter() - t0,
        }
    )


# --- runs ---------------------------------------------------------------------
class RunRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    spec: dict[str, Any]


class ResumeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    extra_evaluations: int = Field(0, ge=0, le=MAX_EVALUATIONS)


def _get(store: R.RunStore, user: UserIdentity, run_id: str) -> dict[str, Any]:
    item = store.get(user.id, run_id)  # keyed by the caller: others' runs are 404
    if item is None:
        raise HTTPException(status_code=404, detail="Run not found")
    return item


@router.post("/runs", status_code=202, summary="Start an optimization run in the background")
async def create_run(
    body: RunRequest,
    user: UserIdentity = Depends(optimizer_admin),
    tokens: TokenCheckResult = Depends(require_simulation_tokens("optimizer/runs")),
):
    spec = _spec(body.spec)
    store = R.RunStore()
    if R.active_runs(store, user.id) >= R.MAX_ACTIVE_RUNS:
        raise HTTPException(
            status_code=429,
            detail=f"At most {R.MAX_ACTIVE_RUNS} runs at a time: wait or stop one",
        )
    return await R.create_run(store, user.id, spec, metered=tokens.should_deduct)


@router.get("/runs", summary="Your runs, newest first")
async def list_runs(user: UserIdentity = Depends(optimizer_admin)):
    items = R.RunStore().list(user.id)
    out = [R.summary(it) for it in items]
    return sorted(out, key=lambda r: r.get("created_at") or "", reverse=True)


@router.get("/runs/{run_id}", summary="A run: status and its setup")
async def get_run(run_id: str, user: UserIdentity = Depends(optimizer_admin)):
    store = R.RunStore()
    item = _get(store, user, run_id)
    return {**R.summary(item), "spec": await store.load(run_id, R.SPEC)}


@router.get("/runs/{run_id}/history", summary="Evaluations and iterations since a position")
async def get_history(
    run_id: str,
    since: int = Query(0, ge=0, description="first evaluation to return"),
    since_iteration: int = Query(0, ge=0),
    limit: int = Query(R.HISTORY_PAGE, ge=1, le=R.HISTORY_PAGE),
    user: UserIdentity = Depends(optimizer_admin),
):
    store = R.RunStore()
    item = _get(store, user, run_id)
    history = await store.load(run_id, R.HISTORY) or R.empty_history()
    evaluations = history["evaluations"][since : since + limit]
    return {
        "run": R.summary(item),
        "evaluations": evaluations,
        "iterations": history["iterations"][since_iteration:],
        "pareto": history.get("pareto", []),
        "total_evaluations": len(history["evaluations"]),
        "more": since + len(evaluations) < len(history["evaluations"]),
    }


@router.post("/runs/{run_id}/stop", summary="Stop a run (after its current iteration)")
async def stop_run(run_id: str, user: UserIdentity = Depends(optimizer_admin)):
    store = R.RunStore()
    item = _get(store, user, run_id)
    if item.get("Status") in R.FINAL:
        return R.summary(item)
    store.update(user.id, run_id, StopRequested=True)
    if item.get("Status") == R.QUEUED or R.summary(item)["stale"]:
        store.update(user.id, run_id, Status=R.STOPPED, StopReason=R.STOPPED_BY_USER)
    return R.summary(store.get(user.id, run_id) or item)


@router.post("/runs/{run_id}/resume", summary="Continue a run, optionally with more evaluations")
async def resume_run(
    run_id: str, body: ResumeRequest, user: UserIdentity = Depends(optimizer_admin)
):
    store = R.RunStore()
    item = _get(store, user, run_id)
    summ = R.summary(item)
    if item.get("Status") not in R.FINAL and not summ["stale"]:
        raise HTTPException(status_code=409, detail="The run is still going")
    if R.active_runs(store, user.id) >= R.MAX_ACTIVE_RUNS:
        raise HTTPException(status_code=429, detail=f"At most {R.MAX_ACTIVE_RUNS} runs at a time")
    try:
        return await R.resume_run(store, user.id, item, body.extra_evaluations)
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc.errors()[0]["msg"]))


@router.delete("/runs/{run_id}", status_code=204, summary="Delete a finished run and its data")
async def delete_run(run_id: str, user: UserIdentity = Depends(optimizer_admin)):
    store = R.RunStore()
    item = _get(store, user, run_id)
    if item.get("Status") not in R.FINAL and not R.summary(item)["stale"]:
        raise HTTPException(status_code=409, detail="Stop the run first")
    await store.delete_objects(run_id)
    store.delete(user.id, run_id)
