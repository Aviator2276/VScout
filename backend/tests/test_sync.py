import json
from concurrent.futures import ThreadPoolExecutor, TimeoutError
from datetime import date, timedelta
from threading import Event as ThreadEvent
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, insert, select

from app.main import create_app
from app.models import (
    ChangeRecord,
    Event,
    EventTeam,
    Match,
    ReferenceState,
    SyncSnapshot,
    SyncSnapshotItem,
    Team,
    User,
)
from app.reference_writes import delete_reference, upsert_reference
from app.security import utcnow
from app.sync import create_snapshot, decode_cursor, encode_cursor, prune_snapshots


@pytest.fixture
def sync(auth):
    client, body, sessions = auth
    login = client.post("/api/v1/auth/login", json=body)
    assert login.status_code == 200
    headers = {"Authorization": f"Bearer {login.json()['accessToken']}"}
    key = f"2026{uuid4().hex}"
    event = {
        "id": key,
        "name": "Sync event",
        "year": 2026,
        "game_id": "future-game",
        "event_type": "regional",
        "start_date": date(2026, 3, 1),
        "end_date": date(2026, 3, 2),
        "timezone": "UTC",
    }
    with sessions.begin() as db:
        upsert_reference(db, "event", event)
        for number in (99150, 99151, 99152):
            upsert_reference(
                db, "team", {"number": number, "nickname": f"Team {number}"}
            )
        for number in (99150, 99151):
            upsert_reference(db, "eventTeam", {"event_key": key, "team_number": number})
        upsert_reference(
            db,
            "match",
            {
                "id": f"{key}_qm1",
                "event_key": key,
                "comp_level": "qm",
                "set_number": 1,
                "match_number": 1,
                "alliances": {
                    "red": {"teamNumbers": [99150]},
                    "blue": {"teamNumbers": [99151]},
                },
            },
        )
    yield client, headers, sessions, key, UUID(login.json()["user"]["id"])
    with sessions.begin() as db:
        global_ids = [key, "99149", "99150", "99151", "99152", "99153"]
        db.execute(
            delete(ChangeRecord).where(
                (ChangeRecord.scope == f"event:{key}")
                | ChangeRecord.envelope["id"].as_string().in_(global_ids)
            )
        )
        db.execute(
            delete(ReferenceState).where(
                (ReferenceState.scope == f"event:{key}")
                | ReferenceState.record_id.in_(global_ids)
            )
        )
        db.execute(delete(Match).where(Match.event_key == key))
        db.execute(delete(EventTeam).where(EventTeam.event_key == key))
        db.execute(delete(Event).where(Event.id == key))
        db.execute(delete(Team).where(Team.number.between(99149, 99153)))


def pull(sync, entities="team", scope="global", cursors=None, limit=500, client=None):
    original, headers, *_ = sync
    return (client or original).get(
        "/api/v1/sync/changes",
        headers=headers,
        params={
            "scope": scope,
            "entities": entities,
            "cursors": json.dumps(cursors or {}),
            "limit": limit,
        },
    )


def test_stable_bootstrap_and_changes_during_paging(sync):
    _, _, sessions, _, _ = sync
    first = pull(sync, limit=1)
    assert first.status_code == 200, first.text
    first = first.json()
    assert first["hasMore"]
    assert first["changes"][0]["id"] == "99150"
    with sessions.begin() as db:
        upsert_reference(
            db, "team", {"number": 99149, "nickname": "Inserted before page boundary"}
        )
        delete_reference(db, "team", {"number": 99152})
        upsert_reference(
            db, "team", {"number": 99151, "nickname": "Updated after snapshot"}
        )
    second = pull(sync, cursors=first["cursors"], limit=1).json()
    assert second["changes"][0]["data"]["nickname"] == "Team 99151"
    assert (
        pull(sync, cursors=first["cursors"], limit=1).json()["changes"]
        == second["changes"]
    )
    final = pull(sync, cursors=second["cursors"], limit=1).json()
    assert final["changes"][0]["id"] == "99152"
    assert final["changes"][0]["op"] == "upsert"
    assert final["hasMore"]
    delta = pull(sync, cursors=final["cursors"]).json()
    assert [(item["id"], item["op"]) for item in delta["changes"]] == [
        ("99149", "upsert"),
        ("99152", "delete"),
        ("99151", "upsert"),
    ]
    assert "data" not in delta["changes"][1]
    assert delta["changes"][2]["rev"] == 2
    assert not delta["hasMore"]
    empty = pull(sync, cursors=delta["cursors"]).json()
    assert empty["changes"] == [] and not empty["hasMore"]


def test_multi_entity_delta_commit_order_and_per_entity_progress(sync):
    _, _, sessions, key, _ = sync
    scope = f"event:{key}"
    bootstrap = pull(sync, "match,eventTeam", scope, limit=1).json()
    all_items = bootstrap["changes"][:]
    while bootstrap["hasMore"]:
        bootstrap = pull(
            sync, "match,eventTeam", scope, bootstrap["cursors"], limit=1
        ).json()
        all_items.extend(bootstrap["changes"])
    assert len(all_items) == 3
    with sessions.begin() as db:
        upsert_reference(
            db, "eventTeam", {"event_key": key, "team_number": 99150, "rank": 1}
        )
        delete_reference(db, "match", {"event_key": key, "id": f"{key}_qm1"})
        upsert_reference(
            db, "eventTeam", {"event_key": key, "team_number": 99151, "rank": 2}
        )
    page = pull(sync, "match,eventTeam", scope, bootstrap["cursors"], limit=1).json()
    assert [row["entity"] for row in page["changes"]] == ["eventTeam"]
    assert page["hasMore"]
    page = pull(sync, "eventTeam,match", scope, page["cursors"], limit=1).json()
    assert page["changes"][0]["entity"] == "match"
    assert page["changes"][0]["op"] == "delete"
    page = pull(sync, "eventTeam,match", scope, page["cursors"], limit=1).json()
    assert page["changes"][0]["id"] == f"{key}_99151"
    assert not page["hasMore"]
    fresh = pull(sync, "match", scope).json()
    assert fresh["changes"] == []


def test_mixed_bootstrap_and_delta_cursors_do_not_skip(sync):
    _, _, sessions, _, _ = sync
    old = pull(sync, "team").json()
    with sessions.begin() as db:
        upsert_reference(db, "team", {"number": 99150, "nickname": "Changed"})
    mixed = pull(sync, "event,team", cursors=old["cursors"], limit=1).json()
    assert mixed["changes"][0]["entity"] == "event"
    assert mixed["hasMore"]
    follow = pull(sync, "event,team", cursors=mixed["cursors"], limit=1).json()
    assert follow["changes"][0]["data"]["nickname"] == "Changed"
    assert not follow["hasMore"]


def test_deleted_event_tombstones_remain_readable(sync):
    _, _, sessions, key, _ = sync
    scope = f"event:{key}"
    start = pull(sync, "eventTeam,match", scope).json()
    with sessions.begin() as db:
        delete_reference(db, "match", {"event_key": key, "id": f"{key}_qm1"})
        for number in (99150, 99151):
            delete_reference(db, "eventTeam", {"event_key": key, "team_number": number})
        delete_reference(db, "event", {"id": key})
    response = pull(sync, "eventTeam,match", scope, start["cursors"])
    assert response.status_code == 200
    assert [row["op"] for row in response.json()["changes"]] == ["delete"] * 3
    assert pull(sync, "eventTeam,match", scope).json()["changes"] == []


def test_cursor_scope_binding_and_future_position(sync):
    client, _, _, key, user_id = sync
    cipher = client.app.state.tokens.cipher
    scope = f"event:{key}"
    page = pull(sync, "match", scope).json()
    token = page["cursors"]["match"]
    state = decode_cursor(cipher, token, user_id, scope, "match")
    other_scope = encode_cursor(cipher, user_id, "event:2026other", "match", state)
    assert pull(sync, "match", scope, {"match": other_scope}).status_code == 422
    state["position"] += 1000000
    ahead = encode_cursor(cipher, user_id, scope, "match", state)
    assert pull(sync, "match", scope, {"match": ahead}).status_code == 410


def test_snapshot_persists_across_api_restart(sync):
    client, _, _, _, _ = sync
    first = pull(sync, limit=1).json()
    with TestClient(
        create_app(client.app.state.settings),
        base_url="https://api.example.com",
        headers={"X-Client-Version": "2.0.0-alpha.0"},
    ) as restarted:
        second = pull(sync, cursors=first["cursors"], limit=1, client=restarted)
    assert second.status_code == 200
    assert second.json()["changes"][0]["id"] == "99151"


def test_cursor_binding_tampering_and_expiry(sync):
    client, _, sessions, _, user_id = sync
    cipher = client.app.state.tokens.cipher
    page = pull(sync).json()
    token = page["cursors"]["team"]
    assert pull(sync, "event", cursors={"event": token}).status_code == 422
    assert pull(sync, cursors={"team": token[:-3] + "bad"}).status_code == 422
    state = decode_cursor(cipher, token, user_id, "global", "team")
    other_user = encode_cursor(
        cipher,
        uuid4(),
        "global",
        "team",
        {
            key: value
            for key, value in state.items()
            if key not in ("user", "scope", "entity", "purpose")
        },
    )
    assert pull(sync, cursors={"team": other_user}).status_code == 422
    state["expires"] = int((utcnow() - timedelta(days=1)).timestamp())
    expired = encode_cursor(cipher, user_id, "global", "team", state)
    response = pull(sync, cursors={"team": expired})
    assert response.status_code == 410
    assert response.json()["code"] == "cursor_expired"
    assert response.headers["cache-control"] == "no-store"
    first = pull(sync, limit=1).json()
    with sessions.begin() as db:
        for snapshot in db.scalars(
            select(SyncSnapshot).where(SyncSnapshot.user_id == user_id)
        ):
            snapshot.expires_at = utcnow() - timedelta(seconds=1)
        db.flush()
        assert prune_snapshots(db) >= 1
    assert pull(sync, cursors=first["cursors"]).status_code == 410
    with sessions() as db:
        assert db.scalar(select(SyncSnapshotItem.snapshot_id).limit(1)) is None


@pytest.mark.parametrize(
    "params",
    [
        {"scope": "other"},
        {"scope": "user", "entities": "message"},
        {"entities": "event,team,scoutEntry"},
        {"entities": "team,team"},
        {"entities": "match"},
        {"limit": 0},
        {"limit": 2001},
        {"cursors": "[]"},
        {"cursors": '{"team":null}'},
        {"cursors": '{"team":"","team":""}'},
        {"cursors": '{"match":"unexpected"}'},
        {"cursors": "not-json"},
    ],
)
def test_bad_queries_do_not_silently_return_partial_sync(sync, params):
    client, headers, *_ = sync
    response = client.get(
        "/api/v1/sync/changes",
        headers=headers,
        params={"scope": "global", "entities": "team", **params},
    )
    assert response.status_code == 422
    assert response.json()["code"] == "validation_failed"


def test_authorization_scope_and_version_gate(sync):
    client, headers, sessions, key, user_id = sync
    page = pull(sync).json()
    assert (
        client.get(
            "/api/v1/sync/changes", params={"scope": "global", "entities": "team"}
        ).status_code
        == 401
    )
    assert (
        client.get(
            "/api/v1/sync/changes",
            headers={**headers, "X-Client-Version": "0.0.0"},
            params={"scope": "global", "entities": "team"},
        ).status_code
        == 426
    )
    assert pull(sync, "match", "event:2026missing").status_code == 404
    assert all(
        row["eventKey"] == key
        for row in pull(sync, "eventTeam,match", f"event:{key}").json()["changes"]
    )
    with sessions.begin() as db:
        db.get(User, user_id).role = "scouter"
    assert pull(sync, cursors=page["cursors"]).status_code == 200
    with sessions.begin() as db:
        db.get(User, user_id).role = "guest"
    assert pull(sync, cursors=page["cursors"]).status_code == 403
    with sessions.begin() as db:
        db.get(User, user_id).active = False
    assert pull(sync, cursors=page["cursors"]).status_code == 401


def test_large_bootstrap_includes_untracked_existing_rows(sync):
    _, _, sessions, _, _ = sync
    with sessions.begin() as db:
        db.execute(
            insert(Team),
            [
                {"number": number, "nickname": f"Legacy {number}"}
                for number in range(80000, 86000)
            ],
        )
    try:
        cursors, ids = {}, []
        for _ in range(5):
            response = pull(sync, cursors=cursors, limit=2000)
            assert response.status_code == 200
            page = response.json()
            assert len(page["changes"]) <= 2000
            ids.extend(row["id"] for row in page["changes"])
            cursors = page["cursors"]
            if not page["hasMore"]:
                break
        else:
            pytest.fail("Bootstrap did not terminate")
        assert len(ids) == len(set(ids)) == 6003
        assert "80000" in ids and "85999" in ids
        assert pull(sync, cursors=cursors).json()["changes"] == []
    finally:
        with sessions.begin() as db:
            db.execute(delete(Team).where(Team.number.between(80000, 85999)))


def test_writer_waits_for_snapshot_barrier_then_appears_in_delta(sync, monkeypatch):
    client, _, sessions, _, _ = sync
    entered, release, attempting = ThreadEvent(), ThreadEvent(), ThreadEvent()

    def paused(*args, **kwargs):
        state = create_snapshot(*args, **kwargs)
        entered.set()
        assert release.wait(5)
        return state

    monkeypatch.setattr("app.sync.create_snapshot", paused)

    def bootstrap():
        with TestClient(
            client.app,
            base_url="https://api.example.com",
            headers={"X-Client-Version": "2.0.0-alpha.0"},
        ) as other:
            return pull(sync, client=other)

    def write():
        attempting.set()
        with sessions.begin() as db:
            upsert_reference(db, "team", {"number": 99153, "nickname": "After barrier"})

    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(bootstrap)
        try:
            assert entered.wait(5)
            writer = pool.submit(write)
            assert attempting.wait(5)
            with pytest.raises(TimeoutError):
                writer.result(timeout=0.15)
        finally:
            release.set()
        response = first.result(timeout=5)
        writer.result(timeout=5)
    assert response.status_code == 200
    page = response.json()
    assert "99153" not in [row["id"] for row in page["changes"]]
    delta = pull(sync, cursors=page["cursors"]).json()
    assert [row["id"] for row in delta["changes"]] == ["99153"]
