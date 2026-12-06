"""JSON-safe encoding of optimizer state (numpy arrays, non-finite floats, RNG state).

A run is saved after every chunk of work and continued later, possibly in
another process, so everything an algorithm keeps must round-trip exactly.
"""

from __future__ import annotations

import math
from typing import Any

import numpy as np


def encode(value: Any) -> Any:
    if isinstance(value, np.ndarray):
        return {
            "__nd__": [encode(v) for v in value.ravel().tolist()],
            "shape": list(value.shape),
            "dtype": value.dtype.str,
        }
    if isinstance(value, (np.floating, float)):
        f = float(value)
        if math.isnan(f):
            return {"__f__": "nan"}
        if math.isinf(f):
            return {"__f__": "inf" if f > 0 else "-inf"}
        return f
    if isinstance(value, np.integer):
        return int(value)
    if isinstance(value, np.bool_):
        return bool(value)
    if isinstance(value, dict):
        return {str(k): encode(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [encode(v) for v in value]
    return value


def decode(value: Any) -> Any:
    if isinstance(value, dict):
        if "__nd__" in value:
            flat = [decode(v) for v in value["__nd__"]]
            return np.array(flat, dtype=value.get("dtype", "<f8")).reshape(value["shape"])
        if "__f__" in value:
            return float(value["__f__"])
        return {k: decode(v) for k, v in value.items()}
    if isinstance(value, list):
        return [decode(v) for v in value]
    return value


def rng_from_state(state: dict | None, seed: int | None = None) -> np.random.Generator:
    rng = np.random.default_rng(seed)
    if state is not None:
        rng.bit_generator.state = state
    return rng
