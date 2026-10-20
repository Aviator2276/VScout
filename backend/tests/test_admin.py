from concurrent.futures import ThreadPoolExecutor
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, select

from app.admin import WORDS, generate_passphrase
from app.models import IdempotencyRecord, RefreshSession, User, UserSettings
from app.security import password_hasher


@pytest.fixture
def admin(auth):
    client, body, sessions = auth
    login = client.post("/api/v1/auth/login", json=body)
    assert login.status_code == 200
    headers = {"Authorization": f"Bearer {login.json()['accessToken']}"}
    prefix = f"acct-{uuid4()}"
    yield client, headers, prefix, sessions, login.json()["user"]["id"]
    with sessions.begin() as db:
        ids = select(User.id).where(User.username.startswith(prefix))
        db.execute(delete(RefreshSession).where(RefreshSession.user_id.in_(ids)))
        db.execute(delete(User).where(User.username.startswith(prefix)))


def write(client, headers, method, path, body=None, key=None):
    return client.request(
        method,
        f"/api/v1/admin/users{path}",
        json=body,
        headers={**headers, "Idempotency-Key": key or str(uuid4())},
    )


def create(admin, suffix="user", role="scouter", key=None):
    client, headers, prefix, _, _ = admin
    return write(
        client,
        headers,
        "POST",
        "",
        {"username": f"{prefix}-{suffix}", "displayName": "New User", "role": role},
        key,
    )


def test_create_replay_encrypts_passphrase_and_list_never_leaks_it(admin):
    client, headers, _, sessions, actor_id = admin
    key = str(uuid4())
    first = create(admin, key=key)
    assert first.status_code == 201, first.text
    assert first.headers["cache-control"] == "no-store"
    payload = first.json()
    user_id = UUID(payload["user"]["id"])
    assert payload["user"]["rev"] == 1
    assert payload["user"]["active"] is True
    assert payload["user"]["updatedAt"].endswith("Z")
    replay = create(admin, key=key)
    assert replay.content == first.content
    with sessions() as db:
        user = db.get(User, user_id)
        assert password_hasher.verify(payload["passphrase"], user.password_hash)
        assert db.get(UserSettings, user_id).data == {"v": 1, "scouterLevel": "new"}
        record = db.get(IdempotencyRecord, (UUID(actor_id), UUID(key)))
        assert record.encrypted
        assert payload["passphrase"].encode() not in record.body
        assert client.app.state.tokens.cipher.decrypt(record.body) == first.content
    listed = client.get("/api/v1/admin/users", headers=headers)
    assert listed.status_code == 200
    assert payload["user"] in listed.json()["items"]
    assert payload["passphrase"] not in listed.text
    assert "password" not in listed.text.lower()
    duplicate = create(admin)
    assert duplicate.status_code == 409
    assert duplicate.json()["code"] == "username_taken"
    changed = create(admin, suffix="other", key=key)
    assert changed.status_code == 422
    login = client.post(
        "/api/v1/auth/login",
        json={
            "username": payload["user"]["username"],
            "password": payload["passphrase"],
            "deviceId": str(uuid4()),
            "deviceName": "Created account",
        },
    )
    assert login.status_code == 200


def test_patch_settings_preserves_unknown_fields_and_replays(admin):
    client, headers, _, sessions, _ = admin
    created = create(admin).json()["user"]
    user_id = UUID(created["id"])
    with sessions.begin() as db:
        db.get(UserSettings, user_id).data = {
            "scouterLevel": "new",
            "futureSetting": {"keep": True},
        }
    key = str(uuid4())
    path = f"/{user_id}"
    patch = {"scouterLevel": "experienced"}
    first = write(client, headers, "PATCH", path, patch, key)
    assert first.status_code == 200
    assert first.json()["rev"] == 2
    assert first.json()["scouterLevel"] == "experienced"
    assert write(client, headers, "PATCH", path, patch, key).content == first.content
    with sessions() as db:
        settings = db.get(UserSettings, user_id)
        assert settings.rev == 2
        assert settings.data["futureSetting"] == {"keep": True}
    assert write(client, headers, "PATCH", path, patch).json()["rev"] == 2


def test_last_admin_and_invalid_patches(admin):
    client, headers, _, _, actor_id = admin
    for patch in ({"active": False}, {"role": "scouter"}):
        response = write(client, headers, "PATCH", f"/{actor_id}", patch)
        assert response.status_code == 409
        assert response.json()["code"] == "last_admin"
        assert response.json()["current"]["id"] == actor_id
    for patch in (
        {},
        {"role": None},
        {"role": "guest"},
        {"active": "false"},
        {"active": None},
        {"scouterLevel": "expert"},
        {"password": "no"},
    ):
        response = write(client, headers, "PATCH", f"/{actor_id}", patch)
        assert response.status_code == 422
    assert (
        write(client, headers, "PATCH", f"/{uuid4()}", {"active": False}).json()[
            "current"
        ]
        is None
    )
    assert (
        write(client, headers, "POST", f"/{uuid4()}/revoke-sessions").status_code == 404
    )


def test_revoke_invalidates_all_devices_once(admin):
    client, headers, _, sessions, _ = admin
    created = create(admin).json()
    user = created["user"]
    tokens, cookies = [], []
    for _ in range(2):
        result = client.post(
            "/api/v1/auth/login",
            json={
                "username": user["username"],
                "password": created["passphrase"],
                "deviceId": str(uuid4()),
                "deviceName": "Phone",
            },
        )
        assert result.status_code == 200
        tokens.append(result.json()["accessToken"])
        cookies.append(client.cookies.get("vscout_refresh"))
    key = str(uuid4())
    path = f"/{user['id']}/revoke-sessions"
    assert write(client, headers, "POST", path, key=key).status_code == 204
    assert write(client, headers, "POST", path, key=key).status_code == 204
    for token, cookie in zip(tokens, cookies):
        assert (
            client.get(
                "/api/v1/me", headers={"Authorization": f"Bearer {token}"}
            ).status_code
            == 401
        )
        assert (
            client.post(
                "/api/v1/auth/refresh", headers={"Cookie": f"vscout_refresh={cookie}"}
            ).status_code
            == 401
        )
    with sessions() as db:
        assert db.get(User, UUID(user["id"])).auth_version == 2


def test_permissions_rechecked_before_replay_and_guests_hidden(admin):
    client, headers, prefix, sessions, actor_id = admin
    key = str(uuid4())
    created = create(admin, key=key).json()["user"]
    with sessions.begin() as db:
        db.add(User(username=f"{prefix}-guest", display_name="Guest", role="guest"))
    assert all(
        user["role"] != "guest"
        for user in client.get("/api/v1/admin/users", headers=headers).json()["items"]
    )
    for role in ("scouter", "guest"):
        with sessions.begin() as db:
            db.get(User, UUID(actor_id)).role = role
        assert client.get("/api/v1/admin/users", headers=headers).status_code == 403
        assert create(admin, key=key).status_code == 403
        assert (
            write(
                client, headers, "PATCH", f"/{created['id']}", {"active": False}
            ).status_code
            == 403
        )
        assert (
            write(
                client, headers, "POST", f"/{created['id']}/revoke-sessions"
            ).status_code
            == 403
        )


def test_role_changes_and_disable_revoke_sessions(admin):
    client, headers, _, sessions, _ = admin
    created = create(admin).json()
    target = created["user"]
    for patch in ({"role": "admin"}, {"active": False}):
        login = client.post(
            "/api/v1/auth/login",
            json={
                "username": target["username"],
                "password": created["passphrase"],
                "deviceId": str(uuid4()),
                "deviceName": "Phone",
            },
        )
        assert login.status_code == 200
        response = write(client, headers, "PATCH", f"/{target['id']}", patch)
        assert response.status_code == 200
        assert (
            client.get(
                "/api/v1/me",
                headers={"Authorization": f"Bearer {login.json()['accessToken']}"},
            ).status_code
            == 401
        )
        assert client.post("/api/v1/auth/refresh").status_code == 401
    assert (
        write(
            client, headers, "PATCH", f"/{target['id']}", {"active": True}
        ).status_code
        == 200
    )
    with sessions() as db:
        assert db.get(User, UUID(target["id"])).auth_version == 3


def test_concurrent_self_demotions_leave_one_active_admin(admin):
    client, headers, _, sessions, actor_id = admin
    second = create(admin, role="admin").json()
    login = client.post(
        "/api/v1/auth/login",
        json={
            "username": second["user"]["username"],
            "password": second["passphrase"],
            "deviceId": str(uuid4()),
            "deviceName": "Other admin",
        },
    )
    other_headers = {"Authorization": f"Bearer {login.json()['accessToken']}"}

    def demote(item):
        user_id, auth_headers = item
        with TestClient(
            client.app,
            base_url="https://api.example.com",
            headers={"X-Client-Version": "2.0.0-alpha.0"},
        ) as other:
            return write(
                other, auth_headers, "PATCH", f"/{user_id}", {"role": "scouter"}
            )

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(
            pool.map(
                demote, [(actor_id, headers), (second["user"]["id"], other_headers)]
            )
        )
    assert sorted(result.status_code for result in results) == [200, 409]
    with sessions() as db:
        remaining = db.scalars(
            select(User).where(User.role == "admin", User.active.is_(True))
        ).all()
        assert len(remaining) == 1


def test_create_validation_and_normalization(admin):
    client, headers, prefix, _, _ = admin
    response = write(
        client,
        headers,
        "POST",
        "",
        {"username": f" {prefix.upper()}-UPPER ", "displayName": " Name "},
    )
    assert response.status_code == 201
    assert response.json()["user"]["username"] == f"{prefix}-upper"
    assert response.json()["user"]["displayName"] == "Name"
    for body in (
        {"username": " ", "displayName": "Name"},
        {"username": "x", "displayName": " "},
        {"username": "x", "displayName": "Name", "role": "guest"},
        {"username": "x", "displayName": "Name", "active": True},
    ):
        assert write(client, headers, "POST", "", body).status_code == 422
    assert client.get("/api/v1/admin/users").status_code == 401
    assert (
        client.post(
            "/api/v1/admin/users",
            headers=headers,
            json={"username": "x", "displayName": "Name"},
        ).status_code
        == 422
    )


def test_passphrase_wordlist_and_shape(monkeypatch):
    assert len(WORDS) == len(set(WORDS)) == 7776
    assert min(map(len, WORDS)) >= 3
    chosen = ["drop-down", "t-shirt", "yo-yo"]
    assert all(word in WORDS for word in chosen)
    words = iter(chosen)

    def choose(pool):
        assert pool is WORDS
        return next(words)

    def digits(limit):
        assert limit == 100
        return 7

    monkeypatch.setattr("app.admin.secrets.choice", choose)
    monkeypatch.setattr("app.admin.secrets.randbelow", digits)
    assert generate_passphrase() == "drop-down-t-shirt-yo-yo-07"
