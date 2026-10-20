from fastapi import APIRouter, Request
from semver import Version
from starlette.middleware.base import BaseHTTPMiddleware

from app.auth import iso
from app.errors import Problem, handle_problem
from app.security import utcnow

router = APIRouter()


class ClientVersionMiddleware(BaseHTTPMiddleware):
    def __init__(self, app, minimum: str):
        super().__init__(app)
        self.minimum = Version.parse(minimum)
        self.minimum_text = minimum

    async def dispatch(self, request: Request, call_next):
        path = request.url.path.rstrip("/")
        if (
            request.method == "OPTIONS"
            or not path.startswith("/api/v1/")
            or path == "/api/v1/meta"
            or path == "/api/v1/auth"
            or path.startswith("/api/v1/auth/")
        ):
            return await call_next(request)
        values = request.headers.getlist("x-client-version")
        try:
            if len(values) != 1 or len(values[0]) > 128:
                raise ValueError
            version = Version.parse(values[0])
        except ValueError:
            return handle_problem(
                request,
                Problem(
                    422,
                    "validation_failed",
                    errors=[
                        {
                            "path": "header.X-Client-Version",
                            "code": "invalid_version",
                            "message": "X-Client-Version must be one valid SemVer",
                        }
                    ],
                ),
            )
        if version < self.minimum:
            return handle_problem(
                request,
                Problem(426, "upgrade_required", minVersion=self.minimum_text),
            )
        return await call_next(request)


@router.get("/api/v1/meta")
def meta(request: Request):
    return {
        "apiVersion": 1,
        "minClientVersion": request.app.state.settings.min_client_version,
        "serverTime": iso(utcnow()),
        "activeGameId": None,
        "gameSchemaVersions": {},
        "capabilities": {},
    }
