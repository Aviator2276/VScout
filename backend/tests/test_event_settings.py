import json
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete
from sqlalchemy.exc import IntegrityError

from app.models import (
    ChangeRecord,
    Event,
    EventSettings,
    IdempotencyRecord,
    ReferenceState,
    RefreshSession,
    RefreshToken,
    User,
)
from app.reference_writes import delete_reference, upsert_reference
from app.security import digest_token, utcnow


@pytest.fixture
def events(auth):
    client, body, sessions = auth
    login = client.post("/api/v1/auth/login", json=body)
    headers = {"Authorization": f"Bearer {login.json()['accessToken']}"}
    keys = [f"2026{uuid4().hex}" for _ in range(2)]
    records = [
        {
            "id": key,
            "name": "Settings event",
            "year": 2026,
            "game_id": "test-game",
            "event_type": "regional",
            "start_date": date(2026, 3, 1),
            "end_date": date(2026, 3, 2),
            "timezone": "UTC",
        }
        for key in keys
    ]
    with sessions.begin() as db:
        for record in records:
            upsert_reference(db, "event", record)
    guest_ids = []
    yield (
        client,
        headers,
        sessions,
        records,
        guest_ids,
        UUID(login.json()["user"]["id"]),
    )
    with sessions.begin() as db:
        db.execute(
            delete(ChangeRecord).where(
                ChangeRecord.scope.in_([f"event:{key}" for key in keys])
                | ChangeRecord.envelope["id"].as_string().in_(keys)
            )
        )
        db.execute(delete(ReferenceState).where(ReferenceState.record_id.in_(keys)))
        db.execute(delete(Event).where(Event.id.in_(keys)))
        db.execute(delete(User).where(User.id.in_(guest_ids)))


def pull(events, index=0, cursors=None):
    client, headers, _, records, *_ = events
    response = client.get(
        "/api/v1/sync/changes",
        headers=headers,
        params={
            "scope": f"event:{records[index]['id']}",
            "entities": "eventSettings",
            "cursors": json.dumps(cursors or {}),
        },
    )
    assert response.status_code == 200, response.text
    return response.json()


def put(events, rev, record, index=0, key=None, client=None):
    original, headers, _, records, *_ = events
    return (client or original).put(
        f"/api/v1/events/{records[index]['id']}/settings",
        json={"baseRev": rev, "record": record},
        headers={**headers, "Idempotency-Key": key or str(uuid4())},
    )


def guest_session(events, index=0):
    client, _, sessions, records, guest_ids, _ = events
    refresh = str(uuid4())
    with sessions.begin() as db:
        user = User(username=f"guest-{uuid4()}", display_name="Guest", role="guest")
        db.add(user)
        db.flush()
        family = RefreshSession(
            user_id=user.id,
            device_id=uuid4(),
            device_name="Guest phone",
            auth_version=user.auth_version,
            expires_at=utcnow() + timedelta(days=30),
            guest_event_key=records[index]["id"],
        )
        db.add(family)
        db.flush()
        db.add(RefreshToken(digest=digest_token(refresh), session_id=family.id))
        token, _ = client.app.state.tokens.issue(user, family, utcnow())
    guest_ids.append(user.id)
    return family.id, token, refresh


def test_defaults_replay_conflict_and_sync(events):
    _, _, sessions, records, _, actor = events
    first = pull(events)
    initial = first["changes"][0]["data"]
    assert initial["id"] == initial["eventKey"] == records[0]["id"]
    assert initial["rev"] == 1
    assert initial["guestAccess"] == {"enabled": False, "code": None, "rotatedAt": None}
    assert initial["scoutingOpen"] is True
    with sessions.begin() as db:
        assert upsert_reference(db, "event", records[0]) is None
    assert pull(events, cursors=first["cursors"])["changes"] == []
    key = str(uuid4())
    data = {
        "followedPicklistId": str(uuid4()),
        "postScouting": {"openEarly": True},
        "gameOverrides": {"futureScoring": [1, 2]},
        "futureSetting": {"keep": True},
        "id": "ignored",
        "rev": 999,
    }
    updated = put(events, 1, data, key=key)
    assert updated.status_code == 200
    assert updated.json()["id"] == records[0]["id"]
    assert updated.json()["rev"] == 2
    assert put(events, 1, data, key=key).content == updated.content
    conflict = put(events, 1, {"notes": "stale"})
    assert conflict.status_code == 409
    assert conflict.json()["current"] == updated.json()
    next_record = put(events, 2, {"notes": "Latest"}).json()
    assert next_record["futureSetting"] == data["futureSetting"]
    assert next_record["gameOverrides"] == data["gameOverrides"]
    changes = pull(events, cursors=first["cursors"])["changes"]
    assert len(changes) == 2
    assert changes[0]["eventKey"] == records[0]["id"]
    assert changes[0]["opId"] == key
    assert changes[0]["actorId"] == str(actor)
    assert changes[0]["data"] == updated.json()


def test_reference_reimport_preserves_event_configuration(events):
    _, _, sessions, records, *_ = events
    saved = put(
        events,
        1,
        {
            "notes": "Keep me",
            "guestAccess": {"enabled": True, "code": "AB2345"},
        },
    ).json()
    baseline = pull(events)
    with sessions.begin() as db:
        upsert_reference(db, "event", {**records[0], "name": "Updated source name"})
    assert pull(events)["changes"][0]["data"] == saved
    assert pull(events, cursors=baseline["cursors"])["changes"] == []


def test_guest_code_normalization_uniqueness_and_server_timestamp(events):
    first = put(
        events,
        1,
        {
            "guestAccess": {
                "enabled": True,
                "code": "ab2345",
                "rotatedAt": "2000-01-01T00:00:00Z",
            }
        },
    )
    assert first.status_code == 200
    guest = first.json()["guestAccess"]
    assert guest["code"] == "AB2345"
    assert guest["rotatedAt"].endswith("Z")
    assert not guest["rotatedAt"].startswith("2000")
    clash = put(
        events, 1, {"guestAccess": {"enabled": True, "code": "AB2345"}}, index=1
    )
    assert clash.status_code == 409
    assert clash.json()["code"] == "guest_code_taken"
    assert clash.json()["current"]["rev"] == 1
    assert (
        put(
            events, 1, {"guestAccess": {"enabled": False, "code": "AB2345"}}, index=1
        ).status_code
        == 200
    )
    omitted = put(events, 2, {"notes": "Offline preferences edit"})
    assert omitted.json()["guestAccess"] == guest
    assert (
        put(
            events, 3, {"guestAccess": {"enabled": False, "code": "AB2345"}}
        ).status_code
        == 200
    )
    assert (
        put(
            events, 2, {"guestAccess": {"enabled": True, "code": "ab2345"}}, index=1
        ).status_code
        == 200
    )


@pytest.mark.parametrize(
    "change",
    [
        {"enabled": False, "code": "AB2345"},
        {"enabled": True, "code": "CD6789"},
    ],
)
def test_disabling_or_rotating_revokes_only_event_guest_sessions(events, change):
    client, headers, sessions, _, _, _ = events
    assert (
        put(events, 1, {"guestAccess": {"enabled": True, "code": "AB2345"}}).status_code
        == 200
    )
    assert (
        put(
            events, 1, {"guestAccess": {"enabled": True, "code": "GH2345"}}, index=1
        ).status_code
        == 200
    )
    target = [guest_session(events), guest_session(events)]
    other_id, _, _ = guest_session(events, index=1)
    assert put(events, 2, {"guestAccess": change}).status_code == 200
    with sessions() as db:
        assert all(
            db.get(RefreshSession, family_id).revoked for family_id, _, _ in target
        )
        assert not db.get(RefreshSession, other_id).revoked
    for _, token, cookie in target:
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
    assert client.get("/api/v1/me", headers=headers).status_code == 200
    assert (
        client.get("/api/v1/meta").json()["capabilities"].get("guestLogin", False)
        is False
    )


def test_case_only_code_update_does_not_rotate_or_revoke(events):
    _, _, sessions, *_ = events
    initial = put(
        events, 1, {"guestAccess": {"enabled": True, "code": "AB2345"}}
    ).json()
    family_id, _, _ = guest_session(events)
    updated = put(
        events, 2, {"guestAccess": {"enabled": True, "code": "ab2345"}}
    ).json()
    assert updated["guestAccess"] == initial["guestAccess"]
    with sessions() as db:
        assert not db.get(RefreshSession, family_id).revoked


def test_concurrent_code_claims_have_one_winner(events):
    client, *_ = events

    def claim(index):
        with TestClient(
            client.app,
            base_url="https://api.example.com",
            headers={"X-Client-Version": "2.0.0-alpha.0"},
        ) as other:
            return put(
                events,
                1,
                {"guestAccess": {"enabled": True, "code": "AB2345"}},
                index=index,
                client=other,
            )

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(claim, [0, 1]))
    assert sorted(response.status_code for response in results) == [200, 409]


@pytest.mark.parametrize(
    "record",
    [
        {"guestAccess": {"enabled": True}},
        {"guestAccess": {"enabled": True, "code": "ABC01O"}},
        {"guestAccess": {"enabled": True, "code": "ßAB23"}},
        {"guestAccess": {"enabled": "true", "code": "AB2345"}},
        {"guestAccess": None},
        {"scoutingOpen": "true"},
        {"recommender": {"segments": 6}},
        {"metricWeights": {"x": "invalid"}},
        {"postScouting": {"openEarly": 1}},
        {"followedPicklistId": ""},
    ],
)
def test_invalid_configuration_is_rejected(events, record):
    response = put(events, 1, record)
    assert response.status_code == 422
    assert response.json()["code"] == "validation_failed"
    assert pull(events)["changes"][0]["rev"] == 1


def test_authorization_missing_event_and_size_limit(events):
    client, headers, sessions, records, _, actor = events
    response = client.put(
        "/api/v1/events/2026missing/settings",
        headers={**headers, "Idempotency-Key": str(uuid4())},
        json={"baseRev": 1, "record": {}},
    )
    assert response.status_code == 404 and response.json()["current"] is None
    assert put(events, 1, {"large": "x" * 131072}).status_code == 413
    assert (
        client.get(
            f"/api/v1/events/{records[0]['id']}/settings", headers=headers
        ).status_code
        == 405
    )
    for role in ("scouter", "guest"):
        with sessions.begin() as db:
            db.get(User, actor).role = role
        assert put(events, 1, {}).status_code == 403


def test_failure_rolls_back_settings_revocation_log_and_replay(events, monkeypatch):
    client, headers, sessions, records, _, actor = events
    assert (
        put(events, 1, {"guestAccess": {"enabled": True, "code": "AB2345"}}).status_code
        == 200
    )
    family_id, _, _ = guest_session(events)
    baseline = pull(events)
    key = str(uuid4())

    def fail(*args, **kwargs):
        raise RuntimeError("Log failure")

    monkeypatch.setattr("app.event_settings_api.publish", fail)
    with pytest.raises(RuntimeError):
        put(events, 2, {"guestAccess": {"enabled": False, "code": "AB2345"}}, key=key)
    with sessions() as db:
        assert db.get(EventSettings, records[0]["id"]).rev == 2
        assert not db.get(RefreshSession, family_id).revoked
        assert db.get(IdempotencyRecord, (actor, UUID(key))) is None
    assert pull(events, cursors=baseline["cursors"])["changes"] == []
    assert client.get("/api/v1/me", headers=headers).status_code == 200


def test_replay_after_event_deletion_does_not_recreate_settings(events):
    client, _, sessions, records, *_ = events
    key = str(uuid4())
    record = {"guestAccess": {"enabled": True, "code": "AB2345"}}
    saved = put(events, 1, record, key=key)
    assert saved.status_code == 200
    family_id, token, _ = guest_session(events)
    guest_headers = {"Authorization": f"Bearer {token}"}
    assert client.get("/api/v1/me", headers=guest_headers).status_code == 200
    with sessions.begin() as db:
        delete_reference(db, "event", {"id": records[0]["id"]})
    assert client.get("/api/v1/me", headers=guest_headers).status_code == 401
    replay = put(events, 1, record, key=key)
    assert replay.status_code == 200 and replay.content == saved.content
    with sessions() as db:
        assert db.get(EventSettings, records[0]["id"]) is None
        assert db.get(RefreshSession, family_id) is None


def test_event_deletion_and_recreation_keep_settings_revisions(events):
    _, _, sessions, records, *_ = events
    before = pull(events)
    with sessions.begin() as db:
        delete_reference(db, "event", {"id": records[0]["id"]})
    changes = pull(events, cursors=before["cursors"])["changes"]
    assert changes[0]["op"] == "delete" and changes[0]["rev"] == 2
    with sessions.begin() as db:
        upsert_reference(db, "event", records[0])
    current = pull(events)["changes"][0]["data"]
    assert current["rev"] == 3
    assert not current["guestAccess"]["enabled"]


def test_legacy_event_bootstrap_initializes_settings_and_database_enforces_codes(
    events,
):
    _, _, sessions, records, *_ = events
    with sessions.begin() as db:
        db.execute(
            delete(EventSettings).where(EventSettings.event_key == records[0]["id"])
        )
    assert pull(events)["changes"][0]["data"]["rev"] == 1
    with sessions.begin() as db:
        with pytest.raises(IntegrityError), db.begin_nested():
            row = db.get(EventSettings, records[0]["id"])
            row.guest_enabled, row.guest_code = True, None
            db.flush()
        with pytest.raises(IntegrityError), db.begin_nested():
            for record in records:
                row = db.get(EventSettings, record["id"])
                row.guest_enabled, row.guest_code = True, "AB2345"
            db.flush()
