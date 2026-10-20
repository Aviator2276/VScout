from concurrent.futures import ThreadPoolExecutor, TimeoutError
from datetime import date
from threading import Event as ThreadEvent
from uuid import uuid4

import pytest
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError

from app.models import (
    ChangeClock,
    ChangeRecord,
    Event,
    EventTeam,
    Match,
    ReferenceState,
    Team,
)
from app.reference_writes import delete_reference, upsert_reference


@pytest.fixture
def store(auth):
    _, _, sessions = auth
    key = f"2026{uuid4().hex}"
    event = {
        "id": key,
        "name": "Test",
        "year": 2026,
        "game_id": "test-game",
        "event_type": "future-type",
        "start_date": date(2026, 3, 1),
        "end_date": date(2026, 3, 2),
        "timezone": "UTC",
    }
    team = {"number": 99101, "nickname": "Test Team"}
    with sessions.begin() as db:
        upsert_reference(db, "event", event)
        upsert_reference(db, "team", team)
    yield sessions, event, team
    ids = [key, "99101", "99102", "99103", f"{key}_99101", f"{key}_qm1"]
    with sessions.begin() as db:
        db.execute(
            delete(ChangeRecord).where(ChangeRecord.envelope["id"].as_string().in_(ids))
        )
        db.execute(delete(ReferenceState).where(ReferenceState.record_id.in_(ids)))
        db.execute(delete(Match).where(Match.event_key == key))
        db.execute(delete(EventTeam).where(EventTeam.event_key == key))
        db.execute(delete(Event).where(Event.id == key))
        db.execute(delete(Team).where(Team.number.in_([99101, 99102, 99103])))


def position(sessions):
    with sessions() as db:
        return db.get(ChangeClock, 1).position


def test_noop_import_does_not_change_revision_timestamp_or_log(store):
    sessions, event, team = store
    before = position(sessions)
    with sessions() as db:
        updated = db.get(Event, event["id"]).updated_at
    with sessions.begin() as db:
        assert (
            upsert_reference(db, "event", dict(reversed(list(event.items())))) is None
        )
        assert upsert_reference(db, "team", team) is None
    assert position(sessions) == before
    with sessions() as db:
        row = db.get(Event, event["id"])
        assert row.rev == 1
        assert row.updated_at == updated


def test_updates_emit_full_envelopes_and_operation_ids(store):
    sessions, event, team = store
    actor, operation = uuid4(), uuid4()
    with sessions.begin() as db:
        change = upsert_reference(
            db, "team", {**team, "nickname": "Changed"}, actor_id=actor, op_id=operation
        )
    assert change["v"] == 1
    assert change["rev"] == 2
    assert change["op"] == "upsert"
    assert change["eventKey"] is None
    assert change["actorId"] == str(actor)
    assert change["opId"] == str(operation)
    assert change["data"]["city"] is None
    assert change["data"]["nickname"] == "Changed"
    assert change["ts"] == change["data"]["updatedAt"]
    with sessions() as db:
        log = db.scalar(
            select(ChangeRecord).order_by(ChangeRecord.position.desc()).limit(1)
        )
        assert log.envelope == change
        assert log.scope == "global"
        assert db.get(ReferenceState, ("global", "team", "99101")).rev == 2


def test_event_scoped_records_and_opaque_content(store):
    sessions, event, team = store
    key = event["id"]
    values = {
        "event_key": key,
        "team_number": team["number"],
        "stats": {"future": [3, {"x": 1, "y": 2}]},
    }
    match = {
        "id": f"{key}_qm1",
        "event_key": key,
        "comp_level": "qm",
        "set_number": 1,
        "match_number": 1,
        "alliances": {"red": {"teamNumbers": [99101]}, "blue": {"teamNumbers": []}},
        "score_breakdown": {"newGameKey": 4},
    }
    with sessions.begin() as db:
        first = upsert_reference(db, "eventTeam", values)
        second = upsert_reference(db, "match", match)
    assert first["eventKey"] == key
    assert first["id"] == f"{key}_99101"
    assert first["data"]["stats"] == values["stats"]
    assert second["data"]["scoreBreakdown"] == {"newGameKey": 4}
    assert "opId" not in first and "actorId" not in first
    before = position(sessions)
    with sessions.begin() as db:
        assert (
            upsert_reference(
                db, "eventTeam", {**values, "stats": {"future": [3, {"y": 2, "x": 1}]}}
            )
            is None
        )
    assert position(sessions) == before
    with pytest.raises(ValueError, match="scope"), sessions.begin() as db:
        delete_reference(db, "match", {"id": match["id"], "event_key": "2026other"})
    with sessions() as db:
        assert db.get(Match, match["id"]) is not None


def test_delete_and_recreate_preserve_revision_history(store):
    sessions, _, team = store
    with sessions.begin() as db:
        tombstone = delete_reference(db, "team", {"number": team["number"]})
    assert tombstone["rev"] == 2
    assert tombstone["op"] == "delete"
    assert "data" not in tombstone
    before = position(sessions)
    with sessions.begin() as db:
        assert delete_reference(db, "team", {"number": team["number"]}) is None
    assert position(sessions) == before
    with sessions.begin() as db:
        restored = upsert_reference(db, "team", team)
    assert restored["rev"] == 3
    with sessions() as db:
        changes = db.scalars(
            select(ChangeRecord)
            .where(
                ChangeRecord.entity == "team",
                ChangeRecord.envelope["id"].as_string() == "99101",
            )
            .order_by(ChangeRecord.position)
        ).all()
        assert [row.envelope["op"] for row in changes] == ["upsert", "delete", "upsert"]


def test_rollback_is_atomic(store, monkeypatch):
    sessions, _, team = store
    before = position(sessions)
    with pytest.raises(RuntimeError), sessions.begin() as db:
        upsert_reference(db, "team", {**team, "nickname": "Rolled back"})
        raise RuntimeError("crash before commit")
    assert position(sessions) == before
    with sessions() as db:
        assert db.get(Team, team["number"]).nickname == "Test Team"
        assert db.get(ReferenceState, ("global", "team", "99101")).rev == 1

    def fail(*args, **kwargs):
        raise RuntimeError("log write failed")

    monkeypatch.setattr("app.reference_writes.append_change", fail)
    with sessions.begin() as db:
        with pytest.raises(RuntimeError):
            upsert_reference(db, "team", {**team, "nickname": "Not committed"})
    with sessions() as db:
        assert db.get(Team, team["number"]).nickname == "Test Team"


@pytest.mark.parametrize("rollback", [False, True])
def test_commit_order_cannot_skip_a_slow_writer(store, rollback):
    sessions, _, _ = store
    before = position(sessions)
    entered, release, attempting = ThreadEvent(), ThreadEvent(), ThreadEvent()

    def slow():
        try:
            with sessions.begin() as db:
                upsert_reference(db, "team", {"number": 99102, "nickname": "Slow"})
                entered.set()
                assert release.wait(5)
                if rollback:
                    raise RuntimeError("abort")
        except RuntimeError:
            if not rollback:
                raise

    def fast():
        attempting.set()
        with sessions.begin() as db:
            upsert_reference(db, "team", {"number": 99103, "nickname": "Fast"})

    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(slow)
        try:
            assert entered.wait(5)
            second = pool.submit(fast)
            assert attempting.wait(5)
            with pytest.raises(TimeoutError):
                second.result(timeout=0.15)
            assert position(sessions) == before
        finally:
            release.set()
        first.result(timeout=5)
        second.result(timeout=5)
    with sessions() as db:
        records = db.scalars(
            select(ChangeRecord)
            .where(ChangeRecord.position > before)
            .order_by(ChangeRecord.position)
        ).all()
        assert [row.envelope["id"] for row in records] == (
            ["99103"] if rollback else ["99102", "99103"]
        )
        assert [row.position for row in records] == list(
            range(before + 1, before + 1 + len(records))
        )


def test_invalid_write_and_parent_deletion_leave_no_log(store):
    sessions, event, _ = store
    before = position(sessions)
    with pytest.raises(IntegrityError), sessions.begin() as db:
        upsert_reference(db, "event", {**event, "year": 2025})
    with pytest.raises(ValueError, match="Unexpected"), sessions.begin() as db:
        upsert_reference(db, "event", {**event, "rev": 99})
    assert position(sessions) == before
    with sessions.begin() as db:
        upsert_reference(
            db, "eventTeam", {"event_key": event["id"], "team_number": 99101}
        )
    before = position(sessions)
    with pytest.raises(IntegrityError), sessions.begin() as db:
        delete_reference(db, "event", {"id": event["id"]})
    assert position(sessions) == before


def test_concurrent_identical_imports_create_one_revision(store):
    sessions, _, _ = store
    start = ThreadEvent()
    before = position(sessions)

    def write():
        assert start.wait(5)
        with sessions.begin() as db:
            return upsert_reference(db, "team", {"number": 99102, "nickname": "Same"})

    with ThreadPoolExecutor(max_workers=2) as pool:
        first, second = pool.submit(write), pool.submit(write)
        start.set()
        results = [first.result(timeout=5), second.result(timeout=5)]
    assert sum(result is None for result in results) == 1
    assert next(result for result in results if result is not None)["rev"] == 1
    assert position(sessions) == before + 1


def test_untracked_existing_record_is_registered_without_revision_bump(store):
    sessions, _, _ = store
    values = {"number": 99102, "nickname": "Existing"}
    with sessions.begin() as db:
        db.add(Team(**values, rev=3))
    with sessions() as db:
        timestamp = db.get(Team, 99102).updated_at
    with sessions.begin() as db:
        registered = upsert_reference(db, "team", values)
    assert registered["rev"] == 3
    with sessions.begin() as db:
        assert upsert_reference(db, "team", values) is None
        assert db.get(Team, 99102).updated_at == timestamp


def test_out_of_band_mutation_is_not_silently_accepted(store):
    sessions, _, team = store
    with sessions.begin() as db:
        db.get(Team, team["number"]).nickname = "Untracked edit"
    with pytest.raises(ValueError, match="outside"), sessions.begin() as db:
        upsert_reference(db, "team", team)
