from datetime import date
from uuid import uuid4

import pytest
from sqlalchemy import delete
from sqlalchemy.exc import IntegrityError

from app.models import Event, EventTeam, Match, Team
from app.reference import event_payload, event_team_payload, match_payload, team_payload
from app.security import utcnow


@pytest.fixture
def reference(auth):
    client, credentials, sessions = auth
    login = client.post("/api/v1/auth/login", json=credentials)
    assert login.status_code == 200
    headers = {"Authorization": f"Bearer {login.json()['accessToken']}"}
    suffix = uuid4().hex
    keys = [f"2026{suffix}a", f"2026{suffix}b", f"2025{suffix}"]
    numbers = [2, 10, 65431]
    now = utcnow()
    with sessions.begin() as db:
        for key in keys:
            year = int(key[:4])
            db.add(
                Event(
                    id=key,
                    name="Test event",
                    year=year,
                    game_id="test-game",
                    event_type="future-event-type",
                    start_date=date(year, 3, 1),
                    end_date=date(year, 3, 3),
                    timezone="America/Los_Angeles",
                )
            )
        db.add_all(
            [Team(number=number, nickname=f"Team {number}") for number in numbers]
        )
        db.flush()
        db.add_all(
            [
                EventTeam(
                    event_key=keys[0],
                    team_number=2,
                    rank=1,
                    record={"wins": 2, "losses": 0, "ties": 1},
                    ranking_points=3.5,
                    stats={"futureMetric": {"value": 12}},
                    stats_updated_at=now,
                ),
                EventTeam(event_key=keys[0], team_number=10),
                EventTeam(event_key=keys[1], team_number=65431),
            ]
        )
        for event_key, level, set_number, match_number in [
            (keys[0], "qm", 1, 1),
            (keys[0], "qm", 1, 2),
            (keys[0], "sf", 1, 1),
            (keys[1], "qm", 1, 1),
        ]:
            tail = (
                str(match_number) if level == "qm" else f"{set_number}m{match_number}"
            )
            db.add(
                Match(
                    id=f"{event_key}_{level}{tail}",
                    event_key=event_key,
                    comp_level=level,
                    set_number=set_number,
                    match_number=match_number,
                    alliances={
                        "red": {"teamNumbers": [2], "score": 0},
                        "blue": {"teamNumbers": [10], "score": None},
                    },
                    status="future-status",
                    predicted_time=now,
                    predicted_at=now,
                    score_breakdown={"unknownGameField": [1, 2]},
                    video_keys=["test-video"],
                )
            )
    yield client, headers, sessions, keys, numbers, login.json()["user"]["id"]
    with sessions.begin() as db:
        db.execute(delete(Match).where(Match.event_key.in_(keys)))
        db.execute(delete(EventTeam).where(EventTeam.event_key.in_(keys)))
        db.execute(delete(Event).where(Event.id.in_(keys)))
        db.execute(delete(Team).where(Team.number.in_(numbers)))


def test_reference_serializers(reference):
    _, _, sessions, keys, _, _ = reference
    with sessions() as db:
        event = event_payload(db.get(Event, keys[0]))
        assert event["eventType"] == "future-event-type"
        assert event["startDate"] == "2026-03-01"
        assert event["rev"] == 1
        assert event["updatedAt"].endswith("Z")
        assert team_payload(db.get(Team, 2))["id"] == "2"
        row = event_team_payload(db.get(EventTeam, (keys[0], 2)))
        assert row["id"] == f"{keys[0]}_2"
        assert row["stats"] == {"futureMetric": {"value": 12}}
        match = match_payload(db.get(Match, f"{keys[0]}_qm1"))
        assert match["scoreBreakdown"] == {"unknownGameField": [1, 2]}
        assert match["status"] == "future-status"
        assert match["alliances"]["red"]["score"] == 0
        assert match["scheduledTime"] is None


def test_unrequested_browse_routes_removed(reference):
    client, headers, _, keys, _, _ = reference
    for path in (
        "/events",
        f"/events/{keys[0]}",
        "/teams",
        "/teams/2",
        f"/events/{keys[0]}/teams",
        f"/events/{keys[0]}/teams/2",
        f"/events/{keys[0]}/matches",
        f"/events/{keys[0]}/matches/{keys[0]}_qm1",
    ):
        assert client.get(f"/api/v1{path}", headers=headers).status_code == 404


def test_database_constraints(reference):
    _, _, sessions, keys, _, _ = reference
    invalid_rows = [
        Team(number=0, nickname="Invalid"),
        Team(number=2, nickname="Duplicate"),
        Team(number=99998, nickname="Invalid revision", rev=0),
        EventTeam(event_key="2026missing", team_number=2),
        EventTeam(event_key=keys[0], team_number=99999),
        EventTeam(event_key=keys[0], team_number=2),
        EventTeam(event_key=keys[1], team_number=10, rank=0),
        Match(
            id=f"{keys[1]}_qm2",
            event_key=keys[0],
            comp_level="qm",
            set_number=1,
            match_number=2,
            alliances={},
        ),
    ]
    with sessions.begin() as db:
        for row in invalid_rows:
            with pytest.raises(IntegrityError), db.begin_nested():
                db.add(row)
                db.flush()
        with pytest.raises(IntegrityError), db.begin_nested():
            event = db.get(Event, keys[0])
            event.year = 2025
            db.flush()
        with pytest.raises(IntegrityError), db.begin_nested():
            event = db.get(Event, keys[0])
            event.end_date = date(2026, 2, 1)
            db.flush()
        with pytest.raises(IntegrityError), db.begin_nested():
            db.delete(db.get(Team, 2))
            db.flush()
