"""Compressed transport for large simulation results.

A Lambda request or response may hold 6 MB at most, which a long frequency sweep
exceeds as plain JSON. Large results therefore travel as base64(gzip(JSON)) in
one string field. Only the transport differs: what is stored stays the same.
"""

import base64
import binascii
import gzip
import io
import json
import zlib
from typing import Any, Dict, Optional

from fastapi import HTTPException, status

# Results below this size are sent as plain JSON
PACK_THRESHOLD_BYTES = 1_000_000
# Unpacked size limit: protects the function's memory (512 MB) from oversized
# results and from small inputs that expand enormously
MAX_UNPACKED_BYTES = 40_000_000


def pack_results(results: Optional[Dict[str, Any]]) -> Optional[str]:
    """Packed results, or None if they are small enough for plain JSON."""
    if not results:
        return None
    raw = json.dumps(results, separators=(",", ":"), default=float).encode()
    if len(raw) < PACK_THRESHOLD_BYTES:
        return None
    return base64.b64encode(gzip.compress(raw, compresslevel=6)).decode("ascii")


def unpack_results(packed: str) -> Dict[str, Any]:
    """Reverse of :func:`pack_results`; 400 for invalid, 413 for oversized data."""
    try:
        compressed = base64.b64decode(packed, validate=True)
        with gzip.GzipFile(fileobj=io.BytesIO(compressed)) as stream:
            raw = stream.read(MAX_UNPACKED_BYTES + 1)
        if len(raw) > MAX_UNPACKED_BYTES:
            raise HTTPException(
                413,
                detail="The simulation results are too large to save.",
            )
        results = json.loads(raw)
    except (binascii.Error, OSError, EOFError, zlib.error, ValueError):
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, detail="The packed simulation results are not readable."
        )
    if not isinstance(results, dict):
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, detail="The packed simulation results must be an object."
        )
    return results
