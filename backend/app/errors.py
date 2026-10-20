from fastapi import Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse


class Problem(Exception):
    def __init__(self, status: int, code: str, headers: dict | None = None, **extra):
        self.status = status
        self.code = code
        self.headers = headers or {}
        self.extra = extra


def problem_response(request: Request, status: int, code: str, **extra):
    return {
        "type": f"https://vscout.app/errors/{code}",
        "title": code.replace("_", " ").capitalize(),
        "status": status,
        "code": code,
        "requestId": request.state.request_id,
        **extra,
    }


def handle_problem(request: Request, error: Problem):
    return JSONResponse(
        problem_response(
            request,
            error.status,
            error.code,
            **{
                **({"current": None} if error.status == 409 else {}),
                **({"errors": []} if error.status in (400, 422) else {}),
                **error.extra,
            },
        ),
        status_code=error.status,
        media_type="application/problem+json",
        headers=error.headers,
    )


def handle_validation(request: Request, error: RequestValidationError):
    errors = [
        {
            "path": ".".join(map(str, item["loc"])),
            "message": item["msg"],
            "code": item["type"],
        }
        for item in error.errors()
    ]
    return JSONResponse(
        problem_response(request, 422, "validation_failed", errors=errors),
        status_code=422,
        media_type="application/problem+json",
    )
