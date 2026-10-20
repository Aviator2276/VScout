import json
from concurrent.futures import ThreadPoolExecutor
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, select

from app.cli import create_admin
from app.models import (
    ChangeRecord,
    IdempotencyRecord,
    RefreshSession,
    TeamSettings,
    User,
    UserSettings,
)


@pytest.fixture
def settings(auth):
    client, body, sessions = auth
    first = client.post("/api/v1/auth/login", json=body)
    assert first.status_code == 200
    actor_id = UUID(first.json()["user"]["id"])
    headers = {"Authorization": f"Bearer {first.json()['accessToken']}"}
    with sessions.begin() as db:
        other = create_admin(db, f"other-{uuid4()}", "Other", "other test password")
        other.role = "scouter"
        other_id, username = other.id, other.username
        team = db.get(TeamSettings, "team")
        previous = team.team_number, team.rev, team.updated_at
    other_login = client.post(
        "/api/v1/auth/login",
        json={
            "username": username,
            "password": "other test password",
            "deviceId": str(uuid4()),
            "deviceName": "Other phone",
        },
    )
    assert other_login.status_code == 200
    other_headers = {"Authorization": f"Bearer {other_login.json()['accessToken']}"}
    yield client, sessions, actor_id, headers, other_id, other_headers
    with sessions.begin() as db:
        db.execute(
            delete(ChangeRecord).where(
                (ChangeRecord.scope == f"user:{other_id}")
                | (
                    (ChangeRecord.entity == "user")
                    & (ChangeRecord.envelope["id"].as_string() == str(other_id))
                )
            )
        )
        db.execute(delete(RefreshSession).where(RefreshSession.user_id == other_id))
        db.execute(delete(User).where(User.id == other_id))
        team = db.get(TeamSettings, "team")
        team.team_number, team.rev, team.updated_at = previous


def patch(client, headers, rev, values, key=None):
    return client.patch(
        "/api/v1/me/settings",
        json={"baseRev": rev, "patch": values},
        headers={**headers, "Idempotency-Key": key or str(uuid4())},
    )


def sync(client, headers, scope, entities, cursors=None):
    response = client.get(
        "/api/v1/sync/changes",
        headers=headers,
        params={
            "scope": scope,
            "entities": entities,
            "cursors": json.dumps(cursors or {}),
        },
    )
    assert response.status_code == 200, response.text
    return response.json()


def test_own_settings_unknown_keys_conflicts_and_replay(settings):
    client, sessions, actor, headers, _, _ = settings
    initial = client.get("/api/v1/me/settings", headers=headers).json()
    start = sync(client, headers, "user", "userSettings")
    values = {
        "appBackground": "custom:future-photo",
        "homeLayout": {"widgets": [{"color": "purple", "config": {"future": True}}]},
        "futureKey": {"keep": [1, 2]},
    }
    key = str(uuid4())
    first = patch(client, headers, initial["rev"], values, key)
    assert first.status_code == 200
    current = first.json()
    assert current["id"] == current["userId"] == str(actor)
    assert current["rev"] == initial["rev"] + 1
    assert current["updatedAt"].endswith("Z")
    assert first.headers["cache-control"] == "no-store"
    assert patch(client, headers, initial["rev"], values, key).content == first.content
    conflict = patch(client, headers, initial["rev"], {"theme": "dark"})
    assert conflict.status_code == 409
    assert conflict.json()["code"] == "rev_conflict"
    assert conflict.json()["current"] == current
    newer = patch(client, headers, current["rev"], {"theme": "dark"}).json()
    assert newer["futureKey"] == values["futureKey"]
    assert newer["homeLayout"] == values["homeLayout"]
    removed = patch(client, headers, newer["rev"], {"futureKey": None}).json()
    assert "futureKey" not in removed
    assert removed["homeLayout"] == values["homeLayout"]
    delta = sync(client, headers, "user", "userSettings", start["cursors"])
    assert len(delta["changes"]) == 3
    assert delta["changes"][0]["opId"] == key
    assert delta["changes"][0]["data"] == current
    assert delta["changes"][0]["actorId"] == str(actor)
    with sessions() as db:
        rows = db.scalars(
            select(ChangeRecord).where(ChangeRecord.scope == f"user:{actor}")
        ).all()
        assert all(row.entity == "userSettings" for row in rows)


def test_unwritten_settings_conflict_is_complete_and_persistent(settings):
    client, sessions, actor, headers, _, _ = settings
    with sessions.begin() as db:
        db.execute(delete(UserSettings).where(UserSettings.user_id == actor))
    conflict = patch(client, headers, 0, {"theme": "dark"})
    assert conflict.status_code == 409
    current = conflict.json()["current"]
    assert current["id"] == current["userId"] == str(actor)
    assert current["rev"] == 1 and current["scouterLevel"] == "new"
    with sessions() as db:
        assert db.get(UserSettings, actor) is not None
        initial = db.scalar(
            select(ChangeRecord)
            .where(ChangeRecord.scope == f"user:{actor}")
            .order_by(ChangeRecord.position.desc())
            .limit(1)
        )
        assert "opId" not in initial.envelope
    assert client.get("/api/v1/me/settings", headers=headers).json() == current
    assert patch(client, headers, current["rev"], {"theme": "dark"}).status_code == 200


def test_settings_are_private_and_directory_has_no_secrets(settings):
    client, _, actor, headers, other, other_headers = settings
    owner_start = sync(client, headers, "user", "userSettings")
    other_start = sync(client, other_headers, "user", "userSettings")
    assert [row["id"] for row in owner_start["changes"]] == [str(actor)]
    assert [row["id"] for row in other_start["changes"]] == [str(other)]
    assert (
        patch(
            client, headers, 1, {"privateFutureKey": "private-preference"}
        ).status_code
        == 200
    )
    assert (
        sync(client, other_headers, "user", "userSettings", other_start["cursors"])[
            "changes"
        ]
        == []
    )
    stolen = client.get(
        "/api/v1/sync/changes",
        headers=other_headers,
        params={
            "scope": "user",
            "entities": "userSettings",
            "cursors": json.dumps(owner_start["cursors"]),
        },
    )
    assert stolen.status_code == 422
    spoofed = client.get(
        "/api/v1/sync/changes",
        headers=other_headers,
        params={"scope": f"user:{actor}", "entities": "userSettings"},
    )
    assert spoofed.status_code == 422
    directory = sync(client, other_headers, "global", "user")
    assert {str(actor), str(other)} <= {row["id"] for row in directory["changes"]}
    content = json.dumps(directory)
    for secret in (
        "password",
        "authVersion",
        "private-preference",
        "privateFutureKey",
        "scouterLevel",
    ):
        assert secret not in content
    assert patch(client, headers, 2, {"userId": str(other)}).status_code == 422


def test_admin_changes_reach_directory_and_target_private_scope(settings):
    client, _, _, headers, other, other_headers = settings
    directory = sync(client, other_headers, "global", "user")
    own = sync(client, headers, "user", "userSettings")
    target = sync(client, other_headers, "user", "userSettings")
    key = str(uuid4())
    body = {"scouterLevel": "experienced"}
    url = f"/api/v1/admin/users/{other}"
    write_headers = {**headers, "Idempotency-Key": key}
    first = client.patch(url, json=body, headers=write_headers)
    assert first.status_code == 200
    assert client.patch(url, json=body, headers=write_headers).content == first.content
    private = sync(client, other_headers, "user", "userSettings", target["cursors"])
    assert len(private["changes"]) == 1
    assert private["changes"][0]["data"]["scouterLevel"] == "experienced"
    assert private["changes"][0]["opId"] == key
    assert (
        sync(client, headers, "user", "userSettings", own["cursors"])["changes"] == []
    )
    public = sync(client, other_headers, "global", "user", directory["cursors"])
    assert len(public["changes"]) == 1
    assert public["changes"][0]["id"] == str(other)
    assert "scouterLevel" not in public["changes"][0]["data"]


def test_team_settings_admin_only_conflicts_sync_and_auth_payload(settings):
    client, sessions, _, headers, _, other_headers = settings
    bootstrap = sync(client, other_headers, "global", "teamSettings")
    current = bootstrap["changes"][0]["data"]
    body = {"baseRev": current["rev"], "record": {"teamNumber": 254}}
    key = str(uuid4())
    assert (
        client.put(
            "/api/v1/team-settings",
            json=body,
            headers={**other_headers, "Idempotency-Key": key},
        ).status_code
        == 403
    )
    write_headers = {**headers, "Idempotency-Key": key}
    first = client.put("/api/v1/team-settings", json=body, headers=write_headers)
    assert first.status_code == 200
    assert first.json()["teamNumber"] == 254
    assert (
        client.put("/api/v1/team-settings", json=body, headers=write_headers).content
        == first.content
    )
    conflict = client.put(
        "/api/v1/team-settings",
        json=body,
        headers={**headers, "Idempotency-Key": str(uuid4())},
    )
    assert conflict.status_code == 409
    assert conflict.json()["current"] == first.json()
    delta = sync(client, other_headers, "global", "teamSettings", bootstrap["cursors"])
    assert [row["data"] for row in delta["changes"]] == [first.json()]
    assert (
        client.get("/api/v1/me", headers=other_headers).json()["user"]["teamNumber"]
        == 254
    )
    assert client.post("/api/v1/auth/refresh").json()["user"]["teamNumber"] == 254
    for number in (0, 100000, True, "254"):
        invalid = client.put(
            "/api/v1/team-settings",
            json={"baseRev": first.json()["rev"], "record": {"teamNumber": number}},
            headers={**headers, "Idempotency-Key": str(uuid4())},
        )
        assert invalid.status_code == 422
    with sessions() as db:
        assert db.get(TeamSettings, "team").rev == current["rev"] + 1


def test_concurrent_settings_patches_produce_one_update_and_one_conflict(settings):
    client, _, _, headers, _, _ = settings
    start = sync(client, headers, "user", "userSettings")

    def write(color):
        with TestClient(
            client.app,
            base_url="https://api.example.com",
            headers={"X-Client-Version": "2.0.0-alpha.0"},
        ) as other:
            return patch(other, headers, 1, {"appBackground": color})

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(write, ["aurora", "custom:photo"]))
    assert sorted(response.status_code for response in results) == [200, 409]
    assert (
        len(sync(client, headers, "user", "userSettings", start["cursors"])["changes"])
        == 1
    )


def test_failure_rolls_back_document_log_and_replay(settings, monkeypatch):
    client, sessions, actor, headers, _, _ = settings
    start = sync(client, headers, "user", "userSettings")
    key = str(uuid4())

    def fail(*args, **kwargs):
        raise RuntimeError("Failed log append")

    monkeypatch.setattr("app.settings_api.publish", fail)
    with pytest.raises(RuntimeError):
        patch(client, headers, 1, {"theme": "dark"}, key)
    with sessions() as db:
        assert db.get(UserSettings, actor).rev == 1
        assert db.get(IdempotencyRecord, (actor, UUID(key))) is None
    assert (
        sync(client, headers, "user", "userSettings", start["cursors"])["changes"] == []
    )


def test_guests_and_invalid_settings_are_rejected(settings):
    client, sessions, actor, headers, _, _ = settings
    for values in (
        {"rev": 99},
        {"scouterLevel": "expert"},
        {"v": True},
        {"v": 2},
        {"theme": "invalid"},
        {"watchedTeams": [True]},
        {"notifications": {"matchLeadMinutes": 31}},
        {"help": {"underline": None}},
        {"homeLayout": {"widgets": []}, "celebrate": "yes"},
    ):
        assert patch(client, headers, 1, values).status_code == 422
    huge = patch(client, headers, 1, {"large": "x" * 131072})
    assert huge.status_code == 413
    assert (
        client.patch(
            "/api/v1/me/settings", json={"baseRev": 1, "patch": {}}, headers=headers
        ).status_code
        == 422
    )
    with sessions.begin() as db:
        db.get(User, actor).role = "guest"
    assert client.get("/api/v1/me/settings", headers=headers).status_code == 403
    assert patch(client, headers, 1, {"theme": "dark"}).status_code == 403
