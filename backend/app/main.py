from contextlib import asynccontextmanager
from uuid import uuid4

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from app.admin import router as admin_router
from app.auth import router as auth_router
from app.config import Settings
from app.db import make_engine, make_sessions
from app.errors import Problem, handle_problem, handle_validation
from app.event_settings_api import router as event_settings_router
from app.meta import ClientVersionMiddleware
from app.meta import router as meta_router
from app.security import Tokens
from app.settings_api import router as settings_router
from app.sync import router as sync_router


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings()
    engine = make_engine(settings)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        yield
        engine.dispose()

    app = FastAPI(title="VScout API", version="0.1.0", lifespan=lifespan)
    app.state.settings = settings
    app.state.sessions = make_sessions(engine)
    app.state.tokens = Tokens(settings) if settings.auth_key_dir is not None else None
    app.add_exception_handler(Problem, handle_problem)
    app.add_exception_handler(RequestValidationError, handle_validation)
    app.include_router(auth_router)
    app.include_router(admin_router)
    app.include_router(meta_router)
    app.include_router(sync_router)
    app.include_router(settings_router)
    app.include_router(event_settings_router)
    app.add_middleware(ClientVersionMiddleware, minimum=settings.min_client_version)
    app.add_middleware(GZipMiddleware, minimum_size=1000)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[settings.pwa_origin],
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=[
            "Authorization",
            "Idempotency-Key",
            "If-Match",
            "X-Client-Version",
            "Content-Type",
        ],
        expose_headers=["Retry-After", "Date", "ETag", "X-Request-ID"],
    )

    @app.middleware("http")
    async def request_id(request: Request, call_next):
        request.state.request_id = str(uuid4())
        response = await call_next(request)
        response.headers["X-Request-ID"] = request.state.request_id
        if request.url.path.startswith("/api/v1/"):
            response.headers["Cache-Control"] = "no-store"
        return response

    @app.get("/health/live", include_in_schema=False)
    def live():
        return {"status": "ok"}

    @app.get("/health/ready", include_in_schema=False)
    def ready(request: Request):
        try:
            with engine.connect() as connection:
                connection.execute(text("SELECT id FROM users LIMIT 1"))
        except SQLAlchemyError:
            return JSONResponse(
                status_code=503,
                media_type="application/problem+json",
                content={
                    "type": "about:blank",
                    "title": "Service unavailable",
                    "status": 503,
                    "code": "not_ready",
                    "requestId": request.state.request_id,
                },
                headers={"Retry-After": "5"},
            )
        return {"status": "ok"}

    return app
