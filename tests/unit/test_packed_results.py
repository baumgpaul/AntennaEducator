"""Large results travel compressed: a long sweep exceeds Lambda's 6 MB as plain JSON."""

import base64
import gzip
import json
from unittest.mock import AsyncMock, MagicMock

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from backend.common.auth.dependencies import get_current_user
from backend.common.auth.identity import UserIdentity, UserRole
from backend.projects import main, packed_results, submission_routes
from backend.projects.packed_results import pack_results, unpack_results

USER = UserIdentity(id="u1", email="u@x.example", username="u", role=UserRole.USER)
PROJECT = {
    "id": "p1",
    "user_id": "u1",
    "name": "Dipole",
    "simulation_results": {"result_keys": {"parameter_study": "k"}},
    "created_at": "2026-10-01T00:00:00+00:00",
    "updated_at": "2026-10-01T00:00:00+00:00",
}
LARGE = {"parameterStudy": {"values": [i / 7 for i in range(100_000)]}, "note": "Ω"}


def _packed(obj) -> str:
    return base64.b64encode(gzip.compress(json.dumps(obj).encode())).decode()


@pytest.fixture
def api():
    repo, results = AsyncMock(), AsyncMock()
    repo.table = MagicMock()  # update_item is synchronous
    repo.get_project.side_effect = lambda project_id: dict(PROJECT)
    repo.update_project.side_effect = lambda **kw: {
        **PROJECT,
        "simulation_results": kw["simulation_results"],
    }
    results.extract_and_store.return_value = ({"result_keys": {"parameter_study": "k"}}, {})
    main.app.dependency_overrides[get_current_user] = lambda: USER
    main.app.dependency_overrides[main.get_repository] = lambda: repo
    main.app.dependency_overrides[main.get_results_service] = lambda: results
    yield TestClient(main.app), repo, results
    main.app.dependency_overrides.clear()


def test_round_trip_and_size():
    packed = pack_results(LARGE)
    assert unpack_results(packed) == LARGE
    assert len(packed) < len(json.dumps(LARGE))


def test_small_or_missing_results_are_not_packed():
    assert pack_results({"a": 1}) is None
    assert pack_results({}) is None
    assert pack_results(None) is None


@pytest.mark.parametrize("bad", ["%%%", base64.b64encode(b"no gzip").decode(), _packed([1, 2])])
def test_unreadable_input_is_a_400(bad):
    with pytest.raises(HTTPException) as err:
        unpack_results(bad)
    assert err.value.status_code == 400


def test_truncated_input_is_a_400():
    half = base64.b64encode(base64.b64decode(_packed(LARGE))[:5000]).decode()
    with pytest.raises(HTTPException) as err:
        unpack_results(half)
    assert err.value.status_code == 400


def test_data_that_expands_too_much_is_a_413(monkeypatch):
    monkeypatch.setattr(packed_results, "MAX_UNPACKED_BYTES", 1000)
    with pytest.raises(HTTPException) as err:
        unpack_results(_packed({"a": "x" * 5000}))
    assert err.value.status_code == 413


def test_put_stores_packed_results_without_echoing_them(api):
    client, _, results = api
    resp = client.put("/api/projects/p1", json={"simulation_results_packed": _packed(LARGE)})

    assert resp.status_code == 200
    results.extract_and_store.assert_awaited_once_with("p1", LARGE)
    results.hydrate_results.assert_not_awaited()
    assert resp.json()["simulation_results"] is None


def test_put_without_results_leaves_them_alone(api):
    client, repo, results = api
    assert client.put("/api/projects/p1", json={"name": "New name"}).status_code == 200
    results.extract_and_store.assert_not_awaited()
    assert repo.update_project.await_args.kwargs["simulation_results"] is None


def test_renaming_a_project_with_large_results_answers_packed(api):
    client, repo, results = api
    repo.update_project.side_effect = lambda **_: dict(PROJECT)
    results.hydrate_results.return_value = LARGE
    body = client.put("/api/projects/p1?packed=true", json={"name": "New name"}).json()
    assert body["simulation_results"] is None
    assert unpack_results(body["simulation_results_packed"]) == LARGE


def test_get_packs_large_results_only_when_asked(api):
    client, _, results = api
    results.hydrate_results.return_value = LARGE

    packed = client.get("/api/projects/p1?packed=true").json()
    assert packed["simulation_results"] is None
    assert unpack_results(packed["simulation_results_packed"]) == LARGE

    plain = client.get("/api/projects/p1").json()
    assert plain["simulation_results"] == LARGE
    assert plain["simulation_results_packed"] is None

    results.hydrate_results.return_value = {"small": 1}
    small = client.get("/api/projects/p1?packed=true").json()
    assert small["simulation_results"] == {"small": 1}


@pytest.mark.asyncio
async def test_submission_detail_packs_large_results(monkeypatch):
    submission = {
        "submission_id": "s1",
        "course_id": "c1",
        "project_id": "p1",
        "user_id": "u1",
        "username": "u",
        "project_name": "Dipole",
        "status": "submitted",
        "feedback": "",
        "submitted_at": "2026-10-01",
        "reviewed_at": "",
        "reviewed_by": "",
        "frozen_simulation_results": LARGE,
    }
    repo = MagicMock()
    repo.get_submission.side_effect = lambda *_: dict(submission)
    monkeypatch.setattr(submission_routes, "_get_submission_repo", lambda: repo)

    packed = await submission_routes.get_submission_detail("c1", "s1", packed=True, user=USER)
    assert packed.frozen_simulation_results is None
    assert unpack_results(packed.frozen_simulation_results_packed) == LARGE

    plain = await submission_routes.get_submission_detail("c1", "s1", packed=False, user=USER)
    assert plain.frozen_simulation_results == LARGE
