"""Tests for the Preprocessor service."""

from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from backend.common.auth.dependencies import get_current_user
from backend.common.auth.identity import UserIdentity, UserRole
from backend.preprocessor.main import app


def _mock_user():
    """Return a flatrate user so token deduction is skipped entirely."""
    return UserIdentity(
        id="test-user",
        email="t@t.com",
        username="tester",
        role=UserRole.USER,
        simulation_tokens=9999,
        flatrate_until=datetime.now(timezone.utc) + timedelta(days=365),
    )


@pytest.fixture
def client():
    """Create a test client for the FastAPI application with mocked auth."""
    app.dependency_overrides[get_current_user] = _mock_user
    c = TestClient(app)
    yield c
    app.dependency_overrides.clear()


def test_health_check(client):
    """Test the health check endpoint."""
    response = client.get("/health")
    assert response.status_code == 200

    data = response.json()
    assert data["status"] == "healthy"
    assert data["service"] == "preprocessor"
    assert data["version"] == "0.1.0"
    assert "timestamp" in data


def test_create_dipole_basic(client):
    """Test creating a basic dipole antenna."""
    request_data = {
        "length": 1.0,
    }

    response = client.post("/api/antenna/dipole", json=request_data)
    assert response.status_code == 200

    data = response.json()
    assert "element" in data
    assert "mesh" in data
    assert "message" in data

    # Check element
    element = data["element"]
    assert element["type"] == "dipole"
    assert element["parameters"]["length"] == 1.0
    assert element["parameters"]["segments"] == 21

    # Check mesh
    mesh = data["mesh"]
    assert len(mesh["nodes"]) == 22  # 21 segments + 1
    assert len(mesh["edges"]) == 21
    assert len(mesh["radii"]) == 21


def test_create_dipole_with_source(client):
    """Test creating a dipole with a voltage source."""
    request_data = {
        "length": 0.5,
        "segments": 11,
        "source": {
            "type": "voltage",
            "amplitude": {"real": 1.0, "imag": 0.0},
        },
        "name": "Test Dipole",
    }

    response = client.post("/api/antenna/dipole", json=request_data)
    assert response.status_code == 200

    data = response.json()
    element = data["element"]

    assert element["name"] == "Test Dipole"
    assert len(element["sources"]) > 0
    assert element["sources"][0]["type"] == "voltage"
    # Source between center nodes (11 segments = 12 nodes, center between 6 and 7) - 1-based indexing
    assert element["sources"][0]["node_start"] == 6
    assert element["sources"][0]["node_end"] == 7
    assert element["parameters"]["segments"] == 11


def test_create_dipole_invalid_length(client):
    """Test that invalid length returns error."""
    request_data = {
        "length": -1.0,
    }

    response = client.post("/api/antenna/dipole", json=request_data)
    assert response.status_code == 422  # Validation error


def test_create_dipole_zero_length(client):
    """Test that zero length returns error."""
    request_data = {
        "length": 0.0,
    }

    response = client.post("/api/antenna/dipole", json=request_data)
    assert response.status_code == 422  # Validation error


def test_create_loop_basic(client):
    """Test creating a basic loop antenna."""
    request_data = {
        "radius": 0.1,
    }

    response = client.post("/api/antenna/loop", json=request_data)
    assert response.status_code == 200

    data = response.json()
    assert "element" in data
    assert "mesh" in data
    assert "message" in data

    # Check element
    element = data["element"]
    assert element["type"] == "loop"
    assert element["parameters"]["radius"] == 0.1
    assert element["parameters"]["segments"] == 36

    # Check mesh
    mesh = data["mesh"]
    assert len(mesh["nodes"]) == 36  # Circular loop
    assert len(mesh["edges"]) == 36  # Each segment connects to next
    assert len(mesh["radii"]) == 36


def test_create_loop_with_source(client):
    """Test creating a loop with a voltage source."""
    request_data = {
        "radius": 0.05,
        "segments": 24,
        "source": {
            "type": "voltage",
            "amplitude": {"real": 1.0, "imag": 0.0},
        },
        "name": "Test Loop",
    }

    response = client.post("/api/antenna/loop", json=request_data)
    assert response.status_code == 200

    data = response.json()
    element = data["element"]

    assert element["name"] == "Test Loop"
    assert len(element["sources"]) > 0
    assert element["sources"][0]["type"] == "voltage"
    # Source across the wraparound edge (last→first node) - 1-based indexing
    # Closed loop with 24 segments has 24 nodes (no duplicate endpoint)
    assert element["sources"][0]["node_start"] == 24
    assert element["sources"][0]["node_end"] == 1
    assert element["parameters"]["segments"] == 24


def test_create_loop_invalid_radius(client):
    """Test that invalid radius returns error."""
    request_data = {
        "radius": -0.1,
    }

    response = client.post("/api/antenna/loop", json=request_data)
    assert response.status_code == 422  # Validation error


def test_create_rod_basic(client):
    """Test creating a basic rod antenna."""
    request_data = {
        "length": 0.25,
    }

    response = client.post("/api/antenna/rod", json=request_data)
    assert response.status_code == 200

    data = response.json()
    assert "element" in data
    assert "mesh" in data
    assert "message" in data

    # Check element
    element = data["element"]
    assert element["type"] == "rod"
    assert element["parameters"]["length"] == 0.25
    assert element["parameters"]["segments"] == 21

    # Check mesh
    mesh = data["mesh"]
    assert len(mesh["nodes"]) == 22  # 21 segments + 1
    assert len(mesh["edges"]) == 21
    assert len(mesh["radii"]) == 21


def test_create_rod_follows_direction_sent_by_designer(client):
    """The designer sends `direction` (and start/end points), not `orientation`.
    It used to be ignored, so every rod was meshed along +z."""
    request_data = {
        "length": 0.5,
        "base_position": [0.1, 0.2, 0.0],
        "direction": [1.0, 0.0, 0.0],
        "segments": 5,
        "start_point": [0.1, 0.2, 0.0],
        "end_point": [0.6, 0.2, 0.0],
    }
    response = client.post("/api/antenna/rod", json=request_data)
    assert response.status_code == 200
    nodes = response.json()["mesh"]["nodes"]
    assert nodes[0] == pytest.approx([0.1, 0.2, 0.0])
    assert nodes[-1] == pytest.approx([0.6, 0.2, 0.0])


def test_create_rod_orientation_still_accepted(client):
    request_data = {"length": 1.0, "orientation": [0.0, 1.0, 0.0], "segments": 2}
    response = client.post("/api/antenna/rod", json=request_data)
    assert response.json()["mesh"]["nodes"][-1] == pytest.approx([0.0, 1.0, 0.0])


def test_create_rod_with_source(client):
    """Test creating a rod with a current source at base."""
    request_data = {
        "length": 0.5,
        "segments": 11,
        "source": {
            "type": "current",
            "amplitude": {"real": 1.0, "imag": 0.0},
            "position": "base",
        },
        "name": "Test Rod",
    }

    response = client.post("/api/antenna/rod", json=request_data)
    assert response.status_code == 200

    data = response.json()
    element = data["element"]

    assert element["name"] == "Test Rod"
    assert len(element["sources"]) > 0
    assert element["sources"][0]["type"] == "current"
    # Source between first two nodes (at base)
    assert element["sources"][0]["node_start"] == 0
    assert element["sources"][0]["node_end"] == 1
    assert element["parameters"]["segments"] == 11


def test_create_rod_invalid_length(client):
    """Test that invalid length returns error."""
    request_data = {
        "length": 0.0,
    }

    response = client.post("/api/antenna/rod", json=request_data)
    assert response.status_code == 422  # Validation error
