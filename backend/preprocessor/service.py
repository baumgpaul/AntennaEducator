"""Request -> element + mesh, shared by the HTTP endpoints and server-side model
rebuilds (Optimizer Lab), so both mesh a request exactly the same way."""

from __future__ import annotations

from backend.common.models.geometry import AntennaElement, Mesh
from backend.preprocessor.builders import (
    create_dipole,
    create_loop,
    create_rod,
    dipole_to_mesh,
    loop_to_mesh,
    rod_to_mesh,
)
from backend.preprocessor.schemas import (
    DipoleRequest,
    LoopRequest,
    LumpedElementRequest,
    RodRequest,
    SourceRequest,
)


def convert_source(source: SourceRequest | None) -> dict | None:
    """A SourceRequest in the dict form the builders expect."""
    if source is None:
        return None
    return {
        "type": source.type,
        "amplitude": {"real": source.amplitude.real, "imag": source.amplitude.imag},
        "position": source.position,
        "series_R": source.series_R,
        "series_L": source.series_L,
        "series_C_inv": source.series_C_inv,
        "tag": source.tag,
    }


def convert_lumped_elements(elements: list[LumpedElementRequest]) -> list[dict] | None:
    """LumpedElementRequests in the dict form the builders expect."""
    if not elements:
        return None
    return [
        {
            "type": le.type,
            "R": le.R,
            "L": le.L,
            "C_inv": le.C_inv,
            "node_start": le.node_start,
            "node_end": le.node_end,
            "tag": le.tag,
        }
        for le in elements
    ]


def build_dipole(request: DipoleRequest) -> tuple[AntennaElement, Mesh]:
    element = create_dipole(
        length=request.length,
        center_position=request.center_position,
        orientation=request.orientation,
        wire_radius=request.wire_radius,
        gap=request.gap,
        segments=request.segments,
        source=convert_source(request.source),
        lumped_elements=convert_lumped_elements(request.lumped_elements),
        name=request.name,
    )
    return element, dipole_to_mesh(element)


def build_loop(request: LoopRequest) -> tuple[AntennaElement, Mesh]:
    element = create_loop(
        radius=request.radius,
        center_position=request.center_position,
        normal_vector=request.normal_vector,
        wire_radius=request.wire_radius,
        gap=request.gap,
        segments=request.segments,
        source=convert_source(request.source),
        lumped_elements=convert_lumped_elements(request.lumped_elements),
        name=request.name,
    )
    return element, loop_to_mesh(element)


def build_rod(request: RodRequest) -> tuple[AntennaElement, Mesh]:
    element = create_rod(
        length=request.length,
        base_position=request.base_position,
        orientation=request.orientation,
        wire_radius=request.wire_radius,
        segments=request.segments,
        source=convert_source(request.source),
        lumped_elements=convert_lumped_elements(request.lumped_elements),
        name=request.name,
    )
    return element, rod_to_mesh(element)
