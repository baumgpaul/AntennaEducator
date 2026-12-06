"""Background optimization runs: chunks, checkpoints, stop/resume, the API."""

import asyncio
import json
import math
from unittest.mock import MagicMock, patch

import pytest
from botocore.exceptions import ClientError
from fastapi.testclient import TestClient

from backend.common.auth.dependencies import get_current_user
from backend.common.auth.identity import UserIdentity, UserRole
from backend.optimizer import runs as R
from backend.optimizer.spec import OptimizationSpec

ADMIN = UserIdentity(
    id="a1", email="a@x.example", username="a", role=UserRole.ADMIN, simulation_tokens=1000
)
USER = UserIdentity(id="u1", email="u@x.example", username="u", simulation_tokens=1000)


class FakeTable:
    def __init__(self):
        self.items = {}

    def put_item(self, Item):
        self.items[(Item["PK"], Item["SK"])] = dict(Item)

    def get_item(self, Key):
        item = self.items.get((Key["PK"], Key["SK"]))
        return {"Item": dict(item)} if item else {}

    def delete_item(self, Key):
        self.items.pop((Key["PK"], Key["SK"]), None)

    def query(self, KeyConditionExpression, **_):
        pk_cond, sk_cond = KeyConditionExpression.get_expression()["values"]
        pk = pk_cond.get_expression()["values"][1]
        prefix = sk_cond.get_expression()["values"][1]
        return {
            "Items": [
                dict(v) for (p, s), v in self.items.items() if p == pk and s.startswith(prefix)
            ]
        }

    def update_item(
        self,
        Key,
        UpdateExpression,
        ExpressionAttributeValues,
        ExpressionAttributeNames=None,
        ConditionExpression=None,
    ):
        item = self.items[(Key["PK"], Key["SK"])]
        if ConditionExpression:  # the lease
            now = ExpressionAttributeValues[":now"]
            if "LeaseUntil" in item and item["LeaseUntil"] >= now:
                raise ClientError(
                    {"Error": {"Code": "ConditionalCheckFailedException"}}, "UpdateItem"
                )
        for part in UpdateExpression.removeprefix("SET ").split(", "):
            lhs, rhs = part.split(" = ")
            item[(ExpressionAttributeNames or {}).get(lhs, lhs)] = ExpressionAttributeValues[rhs]


class FakeStorage:
    def __init__(self):
        self.objects = {}

    async def store_result(self, project_id, result_type, data):
        # what S3 would store: plain JSON (no Infinity / NaN)
        self.objects[(project_id, result_type)] = json.loads(json.dumps(data, allow_nan=False))

    async def get_result(self, project_id, result_type):
        return self.objects.get((project_id, result_type))

    async def delete_results(self, project_id):
        keys = [k for k in self.objects if k[0] == project_id]
        for k in keys:
            del self.objects[k]
        return len(keys)


@pytest.fixture
def store(monkeypatch):
    monkeypatch.setenv("OPTIMIZER_QUEUE_URL", "https://sqs.example/opt")
    monkeypatch.setenv("ENABLE_OPTIMIZER", "true")
    monkeypatch.setattr(R, "_charge", lambda item, user_id, seconds: True)
    return R.RunStore(table=FakeTable(), storage=FakeStorage(), sqs=MagicMock())


def bench(**over):
    spec = {
        "name": "rosen",
        "problem": {"kind": "benchmark", "function": "rosenbrock", "dim": 2},
        "variables": [
            {"name": "x1", "lower": -2, "upper": 2, "start": -1.2},
            {"name": "x2", "lower": -2, "upper": 2},
        ],
        "cost": [{"kpi": "f", "transform": "minimize"}],
        "optimizer": {"algorithm": "de", "settings": {"population": 10}, "seed": 7},
        "stop": {"max_evaluations": 200},
    }
    spec.update(over)
    return OptimizationSpec.model_validate(spec)


def run(coro):
    return asyncio.run(coro)


def history(store, run_id):
    return run(store.load(run_id, R.HISTORY))


def drain(store, budget=None, limit=500):
    """Deliver the queued messages not delivered yet, until the queue is empty (SQS mock).
    Returns the number of messages (chunks) delivered."""
    n = start = getattr(store, "_delivered", 0)
    while n < store.sqs.send_message.call_count:
        msg = json.loads(store.sqs.send_message.call_args_list[n].kwargs["MessageBody"])
        n += 1
        run(R.run_chunk(msg["optrun"], msg["user_id"], store=store, budget=budget))
        assert n - start < limit
    store._delivered = n
    return n - start


def test_create_queues_only_the_id(store):
    s = run(R.create_run(store, "a1", bench()))
    body = json.loads(store.sqs.send_message.call_args.kwargs["MessageBody"])
    assert body == {"optrun": s["run_id"], "user_id": "a1"}
    assert s["status"] == "queued" and s["max_evaluations"] == 200
    assert run(store.load(s["run_id"], R.SPEC))["problem"]["function"] == "rosenbrock"


def test_run_to_the_end_in_one_chunk(store):
    s = run(R.create_run(store, "a1", bench()))
    assert drain(store) == 1
    item = store.get("a1", s["run_id"])
    assert item["Status"] == "done" and item["StopReason"] == "evaluation budget used"
    h = history(store, s["run_id"])
    assert [e["id"] for e in h["evaluations"]] == list(range(200))
    assert h["evaluations"][0]["values"]["x1"] == -1.2  # start value first
    best = min(e["cost"] for e in h["evaluations"])
    assert float(item["BestCost"]) == pytest.approx(best)
    assert h["iterations"][-1]["best_cost"] == pytest.approx(best)
    assert h["iterations"][-1]["evaluations"] == 200
    assert item["Evaluations"] == 200 and item["LeaseUntil"] == 0


def test_chunks_continue_exactly_where_they_stopped(store):
    """Many tiny chunks (one iteration each) give the same run as one chunk."""
    a = run(R.create_run(store, "a1", bench()))
    drain(store)
    b = run(R.create_run(store, "a1", bench()))
    assert drain(store, budget=1e-9) == 20  # 200 evaluations / population 10
    assert store.get("a1", b["run_id"])["Status"] == "done"
    ha, hb = history(store, a["run_id"]), history(store, b["run_id"])
    assert [e["cost"] for e in hb["evaluations"]] == [e["cost"] for e in ha["evaluations"]]
    assert len(hb["iterations"]) == 20


def test_crash_after_checkpoint_resumes_from_the_state(store):
    a = run(R.create_run(store, "a1", bench()))
    drain(store)
    b = run(R.create_run(store, "a1", bench(stop={"max_evaluations": 50})))
    drain(store)
    rid = b["run_id"]
    # a crash: the history got further than the state (history is written first)
    h = history(store, rid)
    h["evaluations"].append({"id": 50, "cost": -1.0})
    h["iterations"].append({"iteration": 6})
    run(store.put(rid, R.HISTORY, h))
    run(R.resume_run(store, "a1", store.get("a1", rid), extra_evaluations=150))
    drain(store)
    hb = history(store, rid)
    ha = history(store, a["run_id"])
    assert [e["id"] for e in hb["evaluations"]] == list(range(200))
    assert [e["cost"] for e in hb["evaluations"]] == [e["cost"] for e in ha["evaluations"]]
    assert store.get("a1", rid)["MaxEvaluations"] == 200


def test_stop_before_start_and_during_the_run(store, monkeypatch):
    s = run(R.create_run(store, "a1", bench()))
    store.update("a1", s["run_id"], StopRequested=True)
    drain(store)
    assert store.get("a1", s["run_id"])["Status"] == "stopped"

    s = run(R.create_run(store, "a1", bench()))
    calls = []
    monkeypatch.setattr(R, "STOP_POLL_SECONDS", 0.0)
    monkeypatch.setattr(R, "_stop_requested", lambda *a: calls.append(1) or len(calls) > 3)
    drain(store)
    item = store.get("a1", s["run_id"])
    assert item["Status"] == "stopped" and item["StopReason"] == R.STOPPED_BY_USER
    assert 0 < item["Evaluations"] < 200
    assert len(history(store, s["run_id"])["evaluations"]) == item["Evaluations"]


def test_duplicate_delivery_does_not_run_twice(store):
    s = run(R.create_run(store, "a1", bench()))
    assert store.acquire("a1", s["run_id"], 600) is not None  # another worker has it
    assert run(R.run_chunk(s["run_id"], "a1", store=store)) is None
    assert store.get("a1", s["run_id"])["Evaluations"] == 0
    assert history(store, s["run_id"]) is None


def test_failure_is_reported_and_the_run_can_be_resumed(store):
    s = run(R.create_run(store, "a1", bench()))
    del store.storage.objects[(f"optrun-{s['run_id']}", R.SPEC)]
    drain(store)
    item = store.get("a1", s["run_id"])
    assert item["Status"] == "failed" and item["Error"]
    assert item["LeaseUntil"] == 0


def test_failed_designs_are_stored_as_null_cost(store):
    from backend.optimizer.templates import yagi3

    t = yagi3()
    sg = t["suggested"]
    spec = OptimizationSpec.model_validate(
        {
            "problem": {
                "kind": "peec",
                "design": t["design_state"],
                "kpis": sg["kpis"],
                "frequency": sg["frequency"],
            },
            # L_d can go negative: some designs fail
            "variables": [{"name": "L_d", "lower": -0.5, "upper": 0.5, "start": -0.4}],
            "cost": sg["cost"],
            "optimizer": {"algorithm": "sampling", "settings": {"batch": 2}, "seed": 1},
            "stop": {"max_evaluations": 2},
        }
    )
    s = run(R.create_run(store, "a1", spec))
    drain(store)
    first = history(store, s["run_id"])["evaluations"][0]
    assert first["cost"] is None and "greater than 0" in first["error"]
    assert first["terms"] == [None] * 4


def test_clean_makes_json_safe():
    import numpy as np

    out = R.clean({"a": math.inf, "b": [np.float64(1.5), np.nan], "c": np.int64(3)})
    assert out == {"a": None, "b": [1.5, None], "c": 3}
    json.dumps(out, allow_nan=False)


def test_lambda_handler_routes_optimizer_messages():
    from backend.solver import lambda_handler

    event = {
        "Records": [{"eventSource": "aws:sqs", "body": json.dumps({"optrun": "r", "user_id": "u"})}]
    }

    async def fake(*args, **kwargs):
        return None

    with (
        patch("backend.optimizer.runs.run_chunk", side_effect=fake) as chunk,
        patch("backend.solver.jobs.run_job") as job,
    ):
        assert lambda_handler.handler(event, None) == {"batchItemFailures": []}
    chunk.assert_called_once_with("r", "u")
    job.assert_not_called()


# ── API ────────────────────────────────────────────────────────────────────────


@pytest.fixture
def api(store, monkeypatch):
    from backend.solver.main import app

    monkeypatch.setattr(R, "RunStore", lambda: store)
    monkeypatch.setattr(
        "backend.common.auth.token_dependency.charge_simulation_tokens", lambda *a, **k: 0
    )
    app.dependency_overrides[get_current_user] = lambda: ADMIN
    yield TestClient(app), app
    app.dependency_overrides.clear()


def test_api_is_admin_only_and_off_unless_enabled(api, monkeypatch):
    client, app = api
    assert client.get("/api/optimizer/catalog").status_code == 200
    app.dependency_overrides[get_current_user] = lambda: USER
    assert client.get("/api/optimizer/catalog").status_code == 403
    app.dependency_overrides[get_current_user] = lambda: ADMIN
    monkeypatch.setenv("ENABLE_OPTIMIZER", "false")
    assert client.get("/api/optimizer/catalog").status_code == 404


def test_catalog_and_templates(api):
    client, _ = api
    cat = client.get("/api/optimizer/catalog").json()
    assert {a["key"] for a in cat["algorithms"]} >= {"de", "firefly", "pso", "nsga2", "nelder_mead"}
    assert {t["key"] for t in cat["transforms"]} >= {"maximize", "window", "band"}
    assert next(t for t in cat["transforms"] if t["key"] == "band")["params"] == [
        "lo10",
        "lo90",
        "hi90",
        "hi10",
    ]
    assert [t["key"] for t in cat["templates"]][0] == "yagi3"
    assert cat["limits"]["async"] is True
    t = client.get("/api/optimizer/templates/yagi3").json()
    assert t["suggested"]["optimizer"]["algorithm"] == "de"
    assert client.get("/api/optimizer/templates/nope").status_code == 404


def test_evaluate_and_solution(api):
    client, _ = api
    spec = json.loads(bench().model_dump_json())
    r = client.post("/api/optimizer/evaluate", json={"spec": spec, "values": {"x1": 1, "x2": 1}})
    assert r.status_code == 200 and r.json()["cost"] == pytest.approx(0)
    bad = {**spec, "cost": [{"kpi": "nope"}]}
    r = client.post("/api/optimizer/evaluate", json={"spec": bad})
    assert r.status_code == 422 and "unknown KPI" in r.json()["detail"]
    assert client.post("/api/optimizer/solution", json={"spec": spec}).status_code == 422

    from backend.optimizer.templates import yagi3

    t = yagi3()
    sg = t["suggested"]
    peec = {
        "problem": {
            "kind": "peec",
            "design": t["design_state"],
            "kpis": sg["kpis"],
            "frequency": sg["frequency"],
        },
        "variables": sg["variables"],
        "cost": sg["cost"],
    }
    r = client.post("/api/optimizer/solution", json={"spec": peec, "values": {"d_dir": 0.3}})
    assert r.status_code == 200
    sol = r.json()
    assert sol["values"]["d_dir"] == 0.3
    assert len(sol["design_state"]["elements"]) == 3
    lam = 299792458 / 300e6
    assert sol["design_state"]["elements"][2]["position"][0] == pytest.approx(0.3 * lam, rel=1e-9)
    assert len(sol["patterns"]["xy"]) == 360 and max(sol["patterns"]["xy"]) == pytest.approx(
        sol["kpis"]["D_front"], abs=0.05
    )
    assert set(sol["kpis"]) == {"D_front", "FBR", "Z_re", "Z_im"}
    assert sol["solution"]["antenna_solutions"]
    assert sol["frequency"] == pytest.approx(300e6)


def test_run_lifecycle_through_the_api(api):
    client, _ = api
    spec = json.loads(bench().model_dump_json())
    r = client.post("/api/optimizer/runs", json={"spec": spec})
    assert r.status_code == 202
    rid = r.json()["run_id"]
    assert client.post(f"/api/optimizer/runs/{rid}/resume", json={}).status_code == 409
    drain(store=R.RunStore())
    runs = client.get("/api/optimizer/runs").json()
    assert [x["run_id"] for x in runs] == [rid] and runs[0]["status"] == "done"
    detail = client.get(f"/api/optimizer/runs/{rid}").json()
    assert detail["spec"]["name"] == "rosen"

    h = client.get(f"/api/optimizer/runs/{rid}/history", params={"limit": 150}).json()
    assert len(h["evaluations"]) == 150 and h["more"] and h["total_evaluations"] == 200
    h2 = client.get(
        f"/api/optimizer/runs/{rid}/history", params={"since": 150, "since_iteration": 18}
    ).json()
    assert [e["id"] for e in h2["evaluations"]] == list(range(150, 200)) and not h2["more"]
    assert [i["iteration"] for i in h2["iterations"]] == [19, 20]

    r = client.post(f"/api/optimizer/runs/{rid}/resume", json={"extra_evaluations": 50})
    assert r.status_code == 200 and r.json()["status"] == "queued"
    drain(store=R.RunStore())
    assert client.get(f"/api/optimizer/runs/{rid}").json()["evaluations"] == 250

    assert client.delete(f"/api/optimizer/runs/{rid}").status_code == 204
    assert client.get(f"/api/optimizer/runs/{rid}").status_code == 404
    assert R.RunStore().storage.objects == {}


def test_other_users_runs_are_not_found(api):
    client, app = api
    s = run(R.create_run(R.RunStore(), "someone-else", bench()))
    assert client.get(f"/api/optimizer/runs/{s['run_id']}").status_code == 404
    assert client.post(f"/api/optimizer/runs/{s['run_id']}/stop").status_code == 404


def test_at_most_two_active_runs(api):
    client, _ = api
    spec = json.loads(bench().model_dump_json())
    assert client.post("/api/optimizer/runs", json={"spec": spec}).status_code == 202
    assert client.post("/api/optimizer/runs", json={"spec": spec}).status_code == 202
    r = client.post("/api/optimizer/runs", json={"spec": spec})
    assert r.status_code == 429
    rid = client.get("/api/optimizer/runs").json()[0]["run_id"]
    stopped = client.post(f"/api/optimizer/runs/{rid}/stop").json()
    assert stopped["status"] == "stopped"  # queued: stops at once
    assert client.post("/api/optimizer/runs", json={"spec": spec}).status_code == 202


def test_without_a_queue_the_run_goes_on_in_a_thread(store, monkeypatch):
    """Local development: no SQS, the service runs the whole run in a thread."""
    import threading

    monkeypatch.delenv("OPTIMIZER_QUEUE_URL")
    s = run(R.create_run(store, "a1", bench(stop={"max_evaluations": 60})))
    for t in threading.enumerate():
        if t.name == f"optrun-{s['run_id']}":
            t.join(timeout=60)
    item = store.get("a1", s["run_id"])
    assert item["Status"] == "done" and item["Evaluations"] == 60
    store.sqs.send_message.assert_not_called()
