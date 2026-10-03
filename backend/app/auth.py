import secrets
from datetime import UTC, timedelta
from uuid import UUID

import jwt
from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel
from sqlalchemy import case, select, update
from sqlalchemy.dialects.postgresql import insert

from app.errors import Problem
from app.models import LoginBucket, RefreshSession, RefreshToken, User
from app.security import digest_token, password_hasher, utcnow

router = APIRouter()
COOKIE = "vscout_refresh"
COOKIE_PATH = "/api/v1/auth"
DUMMY_HASH = password_hasher.hash(secrets.token_urlsafe(32))


class WireModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)


class Login(WireModel):
    username: str = Field(min_length=1, max_length=128)
    password: str = Field(min_length=1, max_length=1024)
    device_id: UUID
    device_name: str = Field(max_length=80)


class Logout(WireModel):
    device_id: UUID


def tokens_for(request: Request):
    if request.app.state.tokens is None:
        raise Problem(503, "auth_not_configured")
    return request.app.state.tokens


def require_origin(request: Request):
    origin = request.headers.get("origin")
    if origin is not None and origin != request.app.state.settings.pwa_origin:
        raise Problem(403, "forbidden")
    if request.headers.get("sec-fetch-site") == "cross-site":
        raise Problem(403, "forbidden")


def iso(value):
    return value.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def user_payload(user: User):
    return {
        "id": str(user.id),
        "username": user.username,
        "displayName": user.display_name,
        "role": user.role,
        "teamNumber": None,
    }


def session_payload(tokens, user, family, now):
    access, expires = tokens.issue(user, family, now)
    return {
        "accessToken": access,
        "accessExpiresAt": iso(expires),
        "refreshExpiresAt": iso(family.expires_at),
        "user": user_payload(user),
        "deviceId": str(family.device_id),
    }


def set_refresh_cookie(response, token, expires):
    response.set_cookie(
        COOKIE,
        token,
        expires=expires.astimezone(UTC),
        httponly=True,
        secure=True,
        samesite="strict",
        path=COOKIE_PATH,
    )


def rate_limit(request: Request, username: str):
    now = utcnow()
    peer = request.client.host if request.client else "unknown"
    if request.app.state.settings.trust_caddy_client_ip:
        peer = request.headers.get("x-vscout-client-ip", peer)
    retry = 0
    with request.app.state.sessions.begin() as db:
        for name, limit in [(f"ip:{peer}", 300), (f"user:{username}", 10)]:
            statement = insert(LoginBucket).values(
                key=digest_token(name),
                attempts=1,
                resets_at=now + timedelta(minutes=10),
            )
            expired = LoginBucket.resets_at <= now
            statement = statement.on_conflict_do_update(
                index_elements=[LoginBucket.key],
                set_={
                    "attempts": case((expired, 1), else_=LoginBucket.attempts + 1),
                    "resets_at": case(
                        (expired, now + timedelta(minutes=10)),
                        else_=LoginBucket.resets_at,
                    ),
                },
            ).returning(LoginBucket.attempts, LoginBucket.resets_at)
            count, resets = db.execute(statement).one()
            if count > limit:
                retry = max(retry, max(1, int((resets - now).total_seconds())))
    if retry:
        raise Problem(429, "rate_limited", {"Retry-After": str(retry)})


def identity(request: Request, allow_revoked: bool = False):
    tokens = tokens_for(request)
    scheme, _, bearer = request.headers.get("authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not bearer:
        raise Problem(401, "token_invalid")
    try:
        claims = tokens.decode(bearer)
    except jwt.ExpiredSignatureError:
        raise Problem(401, "token_expired") from None
    except (jwt.InvalidTokenError, ValueError, TypeError, KeyError):
        raise Problem(401, "token_invalid") from None
    with request.app.state.sessions() as db:
        user = db.get(User, UUID(claims["sub"]))
        family = db.get(RefreshSession, UUID(claims["sid"]))
        if (
            user is None
            or family is None
            or not user.active
            or family.user_id != user.id
            or user.auth_version != claims["av"]
            or family.auth_version != user.auth_version
            or (family.revoked and not allow_revoked)
            or family.expires_at <= utcnow()
            or claims["cid"] != f"vscout-{user.id}-{family.device_id}"
        ):
            raise Problem(401, "token_invalid")
        return user, family


@router.get("/.well-known/jwks.json")
def jwks(request: Request):
    return {"keys": [tokens_for(request).jwk]}


@router.post("/api/v1/auth/login", dependencies=[Depends(require_origin)])
def login(body: Login, request: Request, response: Response):
    tokens = tokens_for(request)
    username = body.username.strip().lower()
    rate_limit(request, username)
    now = utcnow()
    with request.app.state.sessions.begin() as db:
        user = db.scalar(
            select(User).where(User.username == username).with_for_update()
        )
        hashed = user.password_hash if user and user.password_hash else DUMMY_HASH
        valid = password_hasher.verify(body.password, hashed)
        if not valid or user is None or not user.active or user.role == "guest":
            raise Problem(401, "invalid_credentials")
        db.execute(
            update(RefreshSession)
            .where(
                RefreshSession.user_id == user.id,
                RefreshSession.device_id == body.device_id,
            )
            .values(revoked=True)
        )
        family = RefreshSession(
            user_id=user.id,
            device_id=body.device_id,
            device_name=body.device_name,
            auth_version=user.auth_version,
            expires_at=now + timedelta(days=30),
        )
        db.add(family)
        db.flush()
        refresh = secrets.token_urlsafe(32)
        db.add(RefreshToken(digest=digest_token(refresh), session_id=family.id))
        payload = session_payload(tokens, user, family, now)
    set_refresh_cookie(response, refresh, family.expires_at)
    return payload


@router.post("/api/v1/auth/refresh", dependencies=[Depends(require_origin)])
def refresh(request: Request, response: Response):
    tokens = tokens_for(request)
    cookie = request.cookies.get(COOKIE, "")
    if not cookie or len(cookie) > 256:
        raise Problem(401, "refresh_invalid")
    now = utcnow()
    with request.app.state.sessions.begin() as db:
        token = db.get(RefreshToken, digest_token(cookie))
        if token is None:
            raise Problem(401, "refresh_invalid")
        owner = db.scalar(
            select(RefreshSession.user_id).where(RefreshSession.id == token.session_id)
        )
        user = db.scalar(select(User).where(User.id == owner).with_for_update())
        family = db.scalar(
            select(RefreshSession)
            .where(RefreshSession.id == token.session_id)
            .with_for_update()
        )
        db.refresh(token)
        now = utcnow()
        if (
            user is None
            or family is None
            or not user.active
            or family.revoked
            or family.auth_version != user.auth_version
            or family.expires_at <= now
        ):
            raise Problem(401, "refresh_invalid")
        if token.used_at is not None:
            if now - token.used_at > timedelta(seconds=60) or not token.replacement:
                raise Problem(401, "refresh_invalid")
            replacement = tokens.cipher.decrypt(token.replacement.encode()).decode()
        else:
            replacement = secrets.token_urlsafe(32)
            token.used_at = now
            token.replacement = tokens.cipher.encrypt(replacement.encode()).decode()
            db.add(RefreshToken(digest=digest_token(replacement), session_id=family.id))
            family.expires_at = now + timedelta(days=30)
        payload = session_payload(tokens, user, family, now)
    set_refresh_cookie(response, replacement, family.expires_at)
    return payload


@router.get("/api/v1/me")
def me(request: Request):
    user, family = identity(request)
    return {
        "user": user_payload(user),
        "serverTime": iso(utcnow()),
        "refreshExpiresAt": iso(family.expires_at),
    }


@router.post(
    "/api/v1/auth/logout", dependencies=[Depends(require_origin)], status_code=204
)
def logout(body: Logout, request: Request, response: Response):
    user, family = identity(request, allow_revoked=True)
    if body.device_id != family.device_id:
        raise Problem(403, "forbidden")
    with request.app.state.sessions.begin() as db:
        db.execute(
            update(RefreshSession)
            .where(
                RefreshSession.id == family.id,
                RefreshSession.user_id == user.id,
            )
            .values(revoked=True)
        )
    response.delete_cookie(
        COOKIE, path=COOKIE_PATH, secure=True, httponly=True, samesite="strict"
    )
