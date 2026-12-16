"""Endpoint baca lokal. Request hanya membaca snapshot."""

from asyncio import to_thread
from contextlib import asynccontextmanager
from dataclasses import dataclass

from fastapi import FastAPI, Response

from .capture_manager import CaptureSnapshot
from .health import DeliveryStatus, Live, Metrics, Models, Readiness, Source, Status
from .shared_worker import SharedInference


@dataclass(frozen=True)
class CaptureSources:
    mode: str
    sources: tuple[CaptureSnapshot, ...]


def create_app(service):
    @asynccontextmanager
    async def lifespan(_app):
        try:
            service.start()
            yield
        finally:
            await to_thread(service.shutdown)

    app = FastAPI(lifespan=lifespan, debug=False, docs_url=None, redoc_url=None, openapi_url=None)

    @app.get("/health/live", response_model=Live)
    async def live():
        return Live()

    @app.get("/health/ready", response_model=Readiness, responses={503: {"model": Readiness}})
    async def ready(response: Response):
        result = service.readiness()
        if not result.ready:
            response.status_code = 503
        return result

    @app.get("/api/v1/status", response_model=Status)
    async def status():
        return service.health.status()

    @app.get("/api/v1/models", response_model=Models)
    async def models():
        return service.health.status().models

    @app.get("/api/v1/sources", response_model=Source)
    async def sources():
        return service.health.status().source

    @app.get("/api/v1/capture-sources", response_model=CaptureSources)
    async def capture_sources():
        manager = service.capture_manager
        return CaptureSources(service.settings.runtime_mode, manager.snapshots() if manager is not None else ())

    @app.get("/api/v1/metrics", response_model=Metrics)
    async def metrics():
        return service.health.metrics_snapshot()

    @app.get("/api/v1/delivery", response_model=DeliveryStatus)
    async def delivery():
        return service.delivery_status()

    @app.get("/api/v1/shared-inference", response_model=SharedInference | None)
    async def shared_inference():
        return service.shared_snapshot()

    return app


def server_config(service, *, port=None):
    from uvicorn import Config

    settings = service.settings
    return Config(create_app(service), host=settings.host, port=settings.port if port is None else port,
                  workers=1, reload=False, lifespan="on", ws="none", http="h11", proxy_headers=False,
                  access_log=False, server_header=False, timeout_graceful_shutdown=settings.shutdown_timeout)
