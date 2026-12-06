"""Optimization runs in the background (Optimizer Lab, admin-only preview).

    POST /api/optimizer/runs              spec stored, run queued
    (SQS optimizer queue -> solver Lambda: run_chunk)
        iterates for at most CHUNK_SECONDS (Lambda timeout: 15 min), writes a
        checkpoint (state + history) every CHECKPOINT_SECONDS, then queues
        itself again until a stopping criterion holds or the user stops it
    GET  /api/optimizer/runs/{id}/history  evaluations and iterations so far

Without OPTIMIZER_QUEUE_URL (local development) the run goes on in a thread
of the service instead, without chunks.

Storage
    record   USER#<user> / OPTRUN#<run>   status, progress, lease (DynamoDB)
    objects  results/optrun-<run>/optimizer_{spec,state,history}.json (S3)

The optimizer's state is JSON and resumes bit for bit (optlab), so a chunk
continues exactly where the last one ended. A crash after a checkpoint loses
at most the iterations since then: the history is cut back to the state.
SQS may deliver a message twice; a lease in the record lets only one worker
run a given run at a time.
"""

from __future__ import annotations

import asyncio
import json
import logging
import math
import os
import threading
import time
import traceback
import uuid
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any

import boto3
import numpy as np
from botocore.exceptions import ClientError

from backend.common.storage.provider import ResultType
from backend.optimizer.spec import Evaluator, OptimizationSpec
from optlab import Run

logger = logging.getLogger(__name__)

QUEUED, RUNNING, STOPPED, DONE, FAILED = "queued", "running", "stopped", "done", "failed"
FINAL = (STOPPED, DONE, FAILED)
STOPPED_BY_USER = "stopped by user"

CHUNK_SECONDS = 720.0  # the solver Lambda's timeout is 900 s
CHECKPOINT_SECONDS = 5.0  # dashboard refresh; also what a crash can lose
STOP_POLL_SECONDS = 2.0
LEASE_MARGIN_SECONDS = 150.0  # chunk + margin < SQS visibility timeout (960 s)
LOCAL_LEASE_SECONDS = 6 * 3600.0
STALE_SECONDS = 1200.0  # a "running" run without a checkpoint this long has died
RUN_TTL_DAYS = 90
MAX_ACTIVE_RUNS = 2  # per user: queued or running
HISTORY_PAGE = 2000  # evaluations per history response (Lambda response limit)

SPEC, STATE, HISTORY = (
    ResultType.OPTIMIZER_SPEC,
    ResultType.OPTIMIZER_STATE,
    ResultType.OPTIMIZER_HISTORY,
)


def optimizer_enabled() -> bool:
    return os.getenv("ENABLE_OPTIMIZER", "false").lower() == "true"


def queue_url() -> str:
    return os.getenv("OPTIMIZER_QUEUE_URL", "")


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def clean(value: Any) -> Any:
    """JSON-safe: numpy -> Python, inf/nan -> None (browsers reject Infinity)."""
    if isinstance(value, dict):
        return {str(k): clean(v) for k, v in value.items()}
    if isinstance(value, (list, tuple, np.ndarray)):
        return [clean(v) for v in value]
    if isinstance(value, (np.floating, float)):
        f = float(value)
        return f if math.isfinite(f) else None
    if isinstance(value, np.integer):
        return int(value)
    if isinstance(value, Decimal):
        return int(value) if value == value.to_integral_value() else float(value)
    return value


def _dynamo(value: Any) -> Any:
    """Python -> DynamoDB attribute values (Decimal numbers, no inf/nan)."""
    if isinstance(value, bool) or value is None or isinstance(value, str):
        return value
    if isinstance(value, (int, np.integer)):
        return int(value)
    if isinstance(value, (float, np.floating)):
        f = float(value)
        return Decimal(repr(f)) if math.isfinite(f) else None
    return value


def empty_history() -> dict[str, Any]:
    return {"evaluations": [], "iterations": [], "pareto": []}


def _storage_id(run_id: str) -> str:
    return f"optrun-{run_id}"


class RunStore:
    """Run records (DynamoDB), their objects (S3) and the queue."""

    def __init__(self, table=None, storage=None, sqs=None):
        self._table = table
        self._storage = storage
        self._sqs = sqs

    @property
    def table(self):
        if self._table is None:
            name = os.getenv("DYNAMODB_TABLE_NAME", "antenna-simulator-staging")
            endpoint = os.getenv("DYNAMODB_ENDPOINT_URL")
            resource = (
                boto3.resource("dynamodb", endpoint_url=endpoint)
                if endpoint
                else boto3.resource("dynamodb")
            )
            self._table = resource.Table(name)
        return self._table

    @property
    def storage(self):
        if self._storage is None:
            from backend.common.storage.factory import get_storage_provider

            self._storage = get_storage_provider()
        return self._storage

    @property
    def sqs(self):
        if self._sqs is None:
            self._sqs = boto3.client("sqs")
        return self._sqs

    # --- records ---------------------------------------------------------------
    @staticmethod
    def key(user_id: str, run_id: str) -> dict[str, str]:
        return {"PK": f"USER#{user_id}", "SK": f"OPTRUN#{run_id}"}

    def get(self, user_id: str, run_id: str) -> dict[str, Any] | None:
        return self.table.get_item(Key=self.key(user_id, run_id)).get("Item")

    def list(self, user_id: str) -> list[dict[str, Any]]:
        from boto3.dynamodb.conditions import Key

        items: list[dict[str, Any]] = []
        kwargs: dict[str, Any] = {
            "KeyConditionExpression": Key("PK").eq(f"USER#{user_id}")
            & Key("SK").begins_with("OPTRUN#")
        }
        while True:
            page = self.table.query(**kwargs)
            items += page.get("Items", [])
            if "LastEvaluatedKey" not in page:
                return items
            kwargs["ExclusiveStartKey"] = page["LastEvaluatedKey"]

    def update(self, user_id: str, run_id: str, **fields: Any) -> None:
        fields["UpdatedAt"] = _now_iso()
        names = {f"#{k}": k for k in fields}
        values = {f":{k}": _dynamo(v) for k, v in fields.items()}
        self.table.update_item(
            Key=self.key(user_id, run_id),
            UpdateExpression="SET " + ", ".join(f"#{k} = :{k}" for k in fields),
            ExpressionAttributeNames=names,
            ExpressionAttributeValues=values,
        )

    def acquire(self, user_id: str, run_id: str, seconds: float) -> str | None:
        """Lease the run for `seconds`; None if another worker holds it."""
        token, now = str(uuid.uuid4()), time.time()
        try:
            self.table.update_item(
                Key=self.key(user_id, run_id),
                UpdateExpression="SET LeaseToken = :t, LeaseUntil = :u",
                ConditionExpression="attribute_not_exists(LeaseUntil) OR LeaseUntil < :now",
                ExpressionAttributeValues={
                    ":t": token,
                    ":u": Decimal(int(now + seconds)),
                    ":now": Decimal(int(now)),
                },
            )
        except ClientError as exc:
            if exc.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException":
                return None
            raise
        return token

    def release(self, user_id: str, run_id: str) -> None:
        self.update(user_id, run_id, LeaseUntil=0)

    def delete(self, user_id: str, run_id: str) -> None:
        self.table.delete_item(Key=self.key(user_id, run_id))

    # --- objects ---------------------------------------------------------------
    async def put(self, run_id: str, kind: ResultType, data: dict[str, Any]) -> None:
        await self.storage.store_result(_storage_id(run_id), kind, data)

    async def load(self, run_id: str, kind: ResultType) -> dict[str, Any] | None:
        return await self.storage.get_result(_storage_id(run_id), kind)

    async def delete_objects(self, run_id: str) -> None:
        await self.storage.delete_results(_storage_id(run_id))

    # --- queue -----------------------------------------------------------------
    def enqueue(self, user_id: str, run_id: str) -> None:
        url = queue_url()
        if url:
            self.sqs.send_message(
                QueueUrl=url, MessageBody=json.dumps({"optrun": run_id, "user_id": user_id})
            )
        else:  # local development: a thread of this process runs it to the end
            threading.Thread(
                target=lambda: asyncio.run(run_chunk(run_id, user_id, self, budget=None)),
                name=f"optrun-{run_id}",
                daemon=True,
            ).start()


# --- creating runs ------------------------------------------------------------
def summary(item: dict[str, Any]) -> dict[str, Any]:
    """A run record for the API."""
    stale = item.get("Status") == RUNNING and _age_seconds(item) > STALE_SECONDS
    return clean(
        {
            "run_id": item["RunId"],
            "name": item.get("Name", ""),
            "status": item.get("Status"),
            "stale": stale,
            "stop_reason": item.get("StopReason"),
            "error": item.get("Error"),
            "problem": item.get("ProblemLabel", ""),
            "algorithm": item.get("Algorithm", ""),
            "evaluations": item.get("Evaluations", 0),
            "iterations": item.get("Iterations", 0),
            "max_evaluations": item.get("MaxEvaluations"),
            "best_cost": item.get("BestCost"),
            "best_id": item.get("BestId"),
            "seconds": item.get("Seconds", 0),
            "stop_requested": bool(item.get("StopRequested")),
            "created_at": item.get("CreatedAt"),
            "updated_at": item.get("UpdatedAt"),
        }
    )


def _age_seconds(item: dict[str, Any]) -> float:
    try:
        t = datetime.fromisoformat(str(item.get("UpdatedAt") or item.get("CreatedAt")))
    except ValueError:
        return 0.0
    return (datetime.now(timezone.utc) - t).total_seconds()


def problem_label(spec: OptimizationSpec) -> str:
    p = spec.problem
    if p.kind == "peec":
        return p.project_name or "PEEC design"
    return f"{p.function} ({p.dim}-D)"


def active_runs(store: RunStore, user_id: str) -> int:
    return sum(
        1
        for it in store.list(user_id)
        if it.get("Status") in (QUEUED, RUNNING) and _age_seconds(it) <= STALE_SECONDS
    )


async def create_run(
    store: RunStore, user_id: str, spec: OptimizationSpec, metered: bool = False
) -> dict[str, Any]:
    run_id = str(uuid.uuid4())
    await store.put(run_id, SPEC, json.loads(spec.model_dump_json()))
    now = _now_iso()
    item = {
        **store.key(user_id, run_id),
        "EntityType": "OPTRUN",
        "RunId": run_id,
        "Name": spec.name or problem_label(spec),
        "ProblemLabel": problem_label(spec),
        "Algorithm": spec.optimizer.algorithm,
        "Status": QUEUED,
        "Evaluations": 0,
        "Iterations": 0,
        "MaxEvaluations": spec.stop.max_evaluations,
        "Seconds": 0,
        "Metered": metered,
        "CreatedAt": now,
        "UpdatedAt": now,
        "TTL": int(time.time()) + RUN_TTL_DAYS * 86400,
    }
    store.table.put_item(Item=item)
    store.enqueue(user_id, run_id)
    return summary(item)


# --- the worker ---------------------------------------------------------------
def _append(history: dict[str, Any], record: dict[str, Any], run: Run) -> None:
    for k, res in enumerate(record["extra"]):
        history["evaluations"].append(
            clean(
                {
                    "id": record["ids"][k],
                    "iteration": record["iteration"],
                    "values": res["values"],
                    "kpis": res["kpis"],
                    "terms": res["terms"],
                    "cost": res["cost"],
                    "error": res["error"],
                }
            )
        )
    history["iterations"].append(
        clean(
            {
                "iteration": record["iteration"],
                "evaluations": run.n_eval,
                "best_cost": record["best_cost"],
                "best_id": record["best_id"],
                "diversity": record["diversity"],
                "seconds": record["seconds"],
                "elapsed": run.elapsed,
            }
        )
    )
    if run.multi_objective:
        history["pareto"] = [a["id"] for a in run.archive]


async def _checkpoint(store: RunStore, user_id: str, run_id: str, run: Run, history) -> None:
    # history first: after a crash between the two writes it is cut back to the state
    await store.put(run_id, HISTORY, history)
    await store.put(run_id, STATE, run.state_dict())
    store.update(
        user_id,
        run_id,
        Evaluations=run.n_eval,
        Iterations=run.iteration,
        BestCost=run.best_cost,
        BestId=run.best_id,
        Seconds=run.elapsed,
    )


def _stop_requested(store: RunStore, user_id: str, run_id: str) -> bool:
    item = store.get(user_id, run_id)
    return item is None or bool(item.get("StopRequested"))


def _charge(item: dict[str, Any], user_id: str, seconds: float) -> bool:
    """Charge a chunk's compute time. False: the balance is used up."""
    from backend.common.auth.token_costs import metered_cost
    from backend.common.auth.token_dependency import _log_usage, charge_metered

    try:
        if not item.get("Metered"):  # flatrate: usage is only logged
            charge_metered(user_id, seconds, endpoint="optimizer/run", flatrate=True)
            return True
        from backend.common.repositories.user_repository import UserRepository

        charged, remaining = UserRepository().charge_user_tokens(user_id, metered_cost(seconds))
        _log_usage(
            user_id=user_id,
            service="compute",
            endpoint="optimizer/run",
            cost=charged,
            balance_after=remaining,
            was_flatrate=False,
        )
        return remaining > 0
    except Exception:
        logger.error("Charging optimizer run failed", exc_info=True)
    return True


async def run_chunk(
    run_id: str,
    user_id: str,
    store: RunStore | None = None,
    budget: float | None = CHUNK_SECONDS,
) -> str | None:
    """Worker: continue a run for at most `budget` seconds (None: to the end).

    Returns the stop reason, or None if the run continues in a new chunk (or
    another worker holds it)."""
    store = store or RunStore()
    item = store.get(user_id, run_id)
    if item is None or item.get("Status") in FINAL:
        return None  # deleted, expired or finished (duplicate delivery)
    if item.get("StopRequested"):
        store.update(user_id, run_id, Status=STOPPED, StopReason=STOPPED_BY_USER)
        return STOPPED_BY_USER
    lease = (budget or LOCAL_LEASE_SECONDS) + LEASE_MARGIN_SECONDS
    if store.acquire(user_id, run_id, lease) is None:
        logger.info("Run %s is held by another worker", run_id)
        return None
    store.update(user_id, run_id, Status=RUNNING)
    started = time.perf_counter()
    try:
        spec = OptimizationSpec.model_validate(await store.load(run_id, SPEC))
        state = await store.load(run_id, STATE)
        run = Run.from_state(state) if state else spec.new_run()
        history = await store.load(run_id, HISTORY) or empty_history()
        history["evaluations"] = history["evaluations"][: run.n_eval]
        history["iterations"] = history["iterations"][: run.iteration]
        evaluator = Evaluator(spec)

        last_checkpoint = last_poll = time.perf_counter()
        step_seconds = 0.0
        reason: str | None = None
        while True:
            reason = run.check_stop()
            if reason:
                break
            now = time.perf_counter()
            if now - last_poll >= STOP_POLL_SECONDS:
                last_poll = now
                if _stop_requested(store, user_id, run_id):
                    reason = STOPPED_BY_USER
                    break
            if (
                budget is not None
                and step_seconds
                and step_seconds * 1.2 > budget - (now - started)
            ):
                break  # the next iteration would not fit (each chunk makes progress)
            record = run.step(evaluator)
            step_seconds = record["seconds"]
            _append(history, record, run)
            if time.perf_counter() - last_checkpoint >= CHECKPOINT_SECONDS:
                await _checkpoint(store, user_id, run_id, run, history)
                last_checkpoint = time.perf_counter()

        run.stop_reason = reason
        await _checkpoint(store, user_id, run_id, run, history)
        if not _charge(item, user_id, time.perf_counter() - started) and not reason:
            reason = run.stop_reason = "token balance used up"
            await store.put(run_id, STATE, run.state_dict())
        if reason:
            status = STOPPED if reason in (STOPPED_BY_USER, "token balance used up") else DONE
            store.update(user_id, run_id, Status=status, StopReason=reason, LeaseUntil=0)
            return reason
        store.update(user_id, run_id, Status=QUEUED, LeaseUntil=0)
        store.enqueue(user_id, run_id)
        return None
    except Exception as exc:
        logger.error("Optimizer run %s failed: %s\n%s", run_id, exc, traceback.format_exc())
        store.update(
            user_id,
            run_id,
            Status=FAILED,
            Error=(str(exc) or type(exc).__name__)[:2000],
            LeaseUntil=0,
        )
        return None


async def resume_run(
    store: RunStore, user_id: str, item: dict[str, Any], extra_evaluations: int
) -> dict[str, Any]:
    """Continue a finished, stopped, failed or dead run, `extra_evaluations` more.

    The stagnation counter starts again; a run that stopped because the
    optimizer converged or reached the target cost stops again at once."""
    run_id = item["RunId"]
    state = await store.load(run_id, STATE)
    max_evals = clean(item.get("MaxEvaluations"))
    if extra_evaluations:
        spec = OptimizationSpec.model_validate(await store.load(run_id, SPEC))
        used = int(item.get("Evaluations", 0))
        base = max(int(spec.stop.max_evaluations or 0), used)
        data = spec.model_dump()
        data["stop"]["max_evaluations"] = base + int(extra_evaluations)
        spec = OptimizationSpec.model_validate(data)  # limits checked again
        await store.put(run_id, SPEC, json.loads(spec.model_dump_json()))
        max_evals = spec.stop.max_evaluations
    if state:
        run = Run.from_state(state)
        run.stop.max_evaluations = max_evals
        run.stop_reason = None
        run.best_history = run.best_history[-1:]
        await store.put(run_id, STATE, run.state_dict())
    store.update(
        user_id,
        run_id,
        Status=QUEUED,
        StopRequested=False,
        StopReason=None,
        Error=None,
        LeaseUntil=0,
        MaxEvaluations=max_evals,
    )
    store.enqueue(user_id, run_id)
    item = store.get(user_id, run_id) or item
    return summary(item)
