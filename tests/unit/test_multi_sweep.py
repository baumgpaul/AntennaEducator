"""Multi-antenna frequency sweep in one request (class-scale load).

A sweep used to send one /solve/multi request per frequency: 100 points were
100 Lambda invocations per student. /solve/multi/sweep (and the job kind
"sweep") take the /solve/multi input plus a list of frequencies and return
exactly the /solve/multi result for each frequency, so the stored sweep format
does not change.
"""

import asyncio
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from backend.common.auth.dependencies import get_current_user
from backend.common.auth.identity import UserIdentity
from backend.solver.jobs import DONE, JobStore, job_kind, run_job

from .test_async_jobs import DIPOLE, FakeStorage, FakeTable

USER = UserIdentity(id="u1", email="u@x.example", username="u", simulation_tokens=100)
ANTENNAS = DIPOLE["antennas"]
FREQS = [2.5e8, 3e8, 3.5e8]
SWEEP = {"frequencies": FREQS, "antennas": ANTENNAS}


def _client():
    from backend.solver.main import app

    app.dependency_overrides[get_current_user] = lambda: USER
    return TestClient(app), app


def _post(path, body):
    client, app = _client()
    try:
        with patch("backend.common.auth.token_dependency.charge_simulation_tokens") as charge:
            resp = client.post(path, json=body)
    finally:
        app.dependency_overrides.clear()
    return resp, charge


def _without_timing(result):
    return {k: v for k, v in result.items() if k != "solve_time"}


def test_sweep_returns_the_single_frequency_result_for_each_frequency():
    resp, charge = _post("/api/solve/multi/sweep", SWEEP)
    assert resp.status_code == 200
    body = resp.json()
    assert body["frequencies"] == FREQS
    assert [r["frequency"] for r in body["results"]] == FREQS

    for f, swept in zip(FREQS, body["results"]):
        single, _ = _post("/api/solve/multi", {"frequency": f, "antennas": ANTENNAS})
        assert _without_timing(swept) == _without_timing(single.json())
    charge.assert_called_once()  # one metered charge for the whole sweep


def test_sweep_rejects_too_many_frequencies():
    with patch("backend.solver.main.settings.max_frequency_points", 2):
        resp, charge = _post("/api/solve/multi/sweep", SWEEP)
    assert resp.status_code == 400
    assert "Too many frequency points" in resp.json()["detail"]
    charge.assert_not_called()  # rejected requests cost nothing


@pytest.mark.parametrize("frequencies", [[], [3e8, 0.0], [3e8, -1e6]])
def test_sweep_needs_positive_frequencies(frequencies):
    resp, _ = _post("/api/solve/multi/sweep", {**SWEEP, "frequencies": frequencies})
    assert resp.status_code == 422


def test_sweep_validates_the_antennas_like_solve_multi():
    no_source = [{**ANTENNAS[0], "voltage_sources": []}]
    resp, _ = _post("/api/solve/multi/sweep", {**SWEEP, "antennas": no_source})
    assert resp.status_code == 400
    assert "source" in resp.json()["detail"]


def test_sweep_needs_authentication():
    from backend.solver.main import app

    resp = TestClient(app).post("/api/solve/multi/sweep", json=SWEEP)
    assert resp.status_code == 401


# ── Async jobs (staging runs with ASYNC_JOBS=lambda) ─────────────────────────


@pytest.fixture
def store(monkeypatch):
    monkeypatch.setenv("ASYNC_JOBS", "lambda")
    monkeypatch.setenv("JOBS_QUEUE_URL", "https://sqs.example/jobs")
    return JobStore(table=FakeTable(), storage=FakeStorage(), sqs=MagicMock())


def _post_job(store, body):
    client, app = _client()
    try:
        with (
            patch("backend.solver.main.JobStore", return_value=store),
            patch("backend.common.auth.token_dependency.charge_simulation_tokens"),
        ):
            return client.post("/api/jobs/sweep", json=body)
    finally:
        app.dependency_overrides.clear()


def test_small_sweep_job_runs_inline(store):
    resp = _post_job(store, SWEEP)
    assert resp.status_code == 200
    assert resp.json()["status"] == "done"
    assert [r["frequency"] for r in resp.json()["result"]["results"]] == FREQS
    store.sqs.send_message.assert_not_called()


def test_big_sweep_job_is_queued_and_the_worker_solves_it(store):
    with patch("backend.solver.main.INLINE_MAX_SECONDS", -1):
        resp = _post_job(store, SWEEP)
    assert resp.status_code == 202
    job_id = resp.json()["job_id"]
    assert store.get("u1", job_id)["Kind"] == "sweep"

    asyncio.run(run_job(job_id, "u1", store=store))
    assert store.get("u1", job_id)["Status"] == DONE
    result = asyncio.run(store.result(job_id))
    assert [r["frequency"] for r in result["results"]] == FREQS


def test_sweep_estimate_scales_with_the_number_of_frequencies():
    from backend.solver.schemas import MultiAntennaRequest, MultiAntennaSweepRequest

    one = job_kind("solve").estimate_seconds(MultiAntennaRequest(frequency=3e8, antennas=ANTENNAS))
    sweep = job_kind("sweep").estimate_seconds(
        MultiAntennaSweepRequest(frequencies=[3e8] * 10, antennas=ANTENNAS)
    )
    assert sweep == pytest.approx(10 * one)
