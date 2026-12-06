"""FastAPI application for the Preprocessor service."""

import os
from datetime import datetime, timezone

from fastapi import Depends, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from backend.common.auth.dependencies import get_current_user
from backend.common.auth.identity import UserIdentity
from backend.common.auth.token_dependency import TokenCheckResult, require_simulation_tokens
from backend.common.utils.error_handler import install_error_handlers
from backend.common.utils.expressions import ExpressionError
from backend.common.utils.logging_config import configure_logging

logger = configure_logging("preprocessor")

from .builders import (
    create_custom,
    custom_to_mesh,
)
from .config import settings
from .schemas import (
    CustomRequest,
    DipoleRequest,
    GeometryResponse,
    LoopRequest,
    RodRequest,
)
from .service import build_dipole, build_loop, build_rod, convert_lumped_elements, convert_source

app = FastAPI(
    title="PEEC Antenna Simulator - Preprocessor Service",
    description="Geometry definition and mesh generation service",
    version=settings.version,
    docs_url=f"{settings.api_prefix}/docs",
    redoc_url=f"{settings.api_prefix}/redoc",
    openapi_url=f"{settings.api_prefix}/openapi.json",
)

if os.getenv("USE_FUNCTION_URL_CORS", "").lower() != "true":
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=settings.cors_credentials,
        allow_methods=settings.cors_methods,
        allow_headers=settings.cors_headers,
    )

install_error_handlers(app)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


_convert_source = convert_source  # used by the custom endpoint
_convert_lumped_elements = convert_lumped_elements


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------


@app.get("/health")
async def health_check():
    """Health check endpoint."""
    return JSONResponse(
        status_code=200,
        content={
            "status": "healthy",
            "service": settings.service_name,
            "version": settings.version,
            "timestamp": datetime.now(timezone.utc).isoformat(),
        },
    )


@app.post(
    f"{settings.api_prefix}/antenna/dipole",
    response_model=GeometryResponse,
    tags=["Antenna Builders"],
)
async def create_dipole_antenna(
    request: DipoleRequest,
    user: UserIdentity = Depends(get_current_user),
    _tokens: TokenCheckResult = Depends(require_simulation_tokens("mesh/dipole")),
):
    """Create a dipole antenna element and generate its mesh."""
    try:
        element, mesh = build_dipole(request)
        return GeometryResponse(
            element=element.model_dump(),
            mesh=mesh.model_dump(),
            message=f"Dipole antenna created: {element.name}",
        )
    except (ValueError, ExpressionError) as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Internal error: {str(e)}")


@app.post(
    f"{settings.api_prefix}/antenna/loop",
    response_model=GeometryResponse,
    tags=["Antenna Builders"],
)
async def create_loop_antenna(
    request: LoopRequest,
    user: UserIdentity = Depends(get_current_user),
    _tokens: TokenCheckResult = Depends(require_simulation_tokens("mesh/loop")),
):
    """Create a circular loop antenna element and generate its mesh."""
    try:
        element, mesh = build_loop(request)
        return GeometryResponse(
            element=element.model_dump(),
            mesh=mesh.model_dump(),
            message=f"Loop antenna created: {element.name}",
        )
    except (ValueError, ExpressionError) as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Internal error: {str(e)}")


@app.post(
    f"{settings.api_prefix}/antenna/rod",
    response_model=GeometryResponse,
    tags=["Antenna Builders"],
)
async def create_rod_antenna(
    request: RodRequest,
    user: UserIdentity = Depends(get_current_user),
    _tokens: TokenCheckResult = Depends(require_simulation_tokens("mesh/rod")),
):
    """Create a rod (monopole) antenna element and generate its mesh."""
    try:
        element, mesh = build_rod(request)
        return GeometryResponse(
            element=element.model_dump(),
            mesh=mesh.model_dump(),
            message=f"Rod antenna created: {element.name}",
        )
    except (ValueError, ExpressionError) as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Internal error: {str(e)}")


@app.post(
    f"{settings.api_prefix}/antenna/custom",
    response_model=GeometryResponse,
    tags=["Antenna Builders"],
)
async def create_custom_antenna(
    request: CustomRequest,
    user: UserIdentity = Depends(get_current_user),
    _tokens: TokenCheckResult = Depends(require_simulation_tokens("mesh/custom")),
):
    """Create a custom antenna element from explicit node/edge definitions."""
    try:
        # Convert nodes and edges to builder dict format
        nodes_dicts = [
            {
                "id": n.id,
                "x": n.x,
                "y": n.y,
                "z": n.z,
                "radius": n.radius,
            }
            for n in request.nodes
        ]
        edges_dicts = [
            {
                "node_start": e.node_start,
                "node_end": e.node_end,
                "radius": e.radius,
            }
            for e in request.edges
        ]

        # Convert sources (custom uses explicit node_start/node_end, not position)
        sources_dicts = None
        if request.sources:
            sources_dicts = [
                {
                    "type": s.type,
                    "amplitude": {"real": s.amplitude.real, "imag": s.amplitude.imag},
                    "node_start": s.node_start if hasattr(s, "node_start") else None,
                    "node_end": s.node_end if hasattr(s, "node_end") else None,
                    "series_R": s.series_R,
                    "series_L": s.series_L,
                    "series_C_inv": s.series_C_inv,
                    "tag": s.tag,
                }
                for s in request.sources
            ]

        lumped_dicts = _convert_lumped_elements(request.lumped_elements)

        element = create_custom(
            nodes=nodes_dicts,
            edges=edges_dicts,
            sources=sources_dicts,
            lumped_elements=lumped_dicts,
            name=request.name,
        )
        mesh = custom_to_mesh(element)
        return GeometryResponse(
            element=element.model_dump(),
            mesh=mesh.model_dump(),
            message=f"Custom antenna created: {element.name}",
        )
    except (ValueError, ExpressionError) as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Internal error: {str(e)}")


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "backend.preprocessor.main:app",
        host=settings.host,
        port=settings.port,
        reload=settings.debug,
    )
