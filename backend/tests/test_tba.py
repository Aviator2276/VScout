import hashlib
import json
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from email.utils import format_datetime
from threading import Event as ThreadEvent
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import delete, select

from app.cli import main
from app.models import (
    ChangeClock,
    ChangeRecord,
    Event,
    EventTeam,
    Match,
    ReferenceState,
    Team,
)
from app.reference_writes import upsert_reference
from app.tba import (
    ImportFailure,
    TBAClient,
    import_event,
    normalize_snapshot,
    retry_delay,
)


@pytest.fixture
def source():
    key = f"2026{uuid4().hex}"
    teams = [
        {
            "key": f"frc{number}",
            "team_number": number,
            "nickname": f"Team {number}",
            "city": "Test City",
            "rookie_year": 2000,
        }
        for number in range(98611, 98617)
    ]
    event = {
        "key": key,
        "name": "Test Regional",
        "year": 2026,
        "event_type": 0,
        "event_type_string": "Regional",
        "start_date": "2026-03-01",
        "end_date": "2026-03-02",
        "timezone": "America/Los_Angeles",
    }
    rankings = {
        "rankings": [
            {
                "team_key": "frc98611",
                "rank": 1,
                "record": {"wins": 6, "losses": 1, "ties": 0},
                "extra_stats": [12],
                "sort_orders": [1.5],
            }
        ],
        "extra_stats_info": [{"name": "Ranking Points"}],
        "sort_order_info": [{"name": "Ranking Score"}],
    }
    matches = [
        {
            "key": f"{key}_qm1",
            "event_key": key,
            "comp_level": "qm",
            "set_number": 1,
            "match_number": 1,
            "time": 1772326800,
            "actual_time": None,
            "predicted_time": 1772326900,
            "winning_alliance": "",
            "score_breakdown": {"futureSeason": {"opaque": [1, 2, {"mode": "new"}]}},
            "alliances": {
                color: {
                    "team_keys": [team["key"] for team in group],
                    "score": -1,
                    "surrogate_team_keys": [],
                    "dq_team_keys": [],
                    "futureFlag": True,
                }
                for color, group in (("red", teams[:3]), ("blue", teams[3:]))
            },
            "videos": [{"type": "youtube", "key": "video123"}],
        }
    ]
    return {"event": event, "teams": teams, "rankings": rankings, "matches": matches}


def snapshot(source):
    return normalize_snapshot(source["event"]["key"], "opaque-game-id", **source)


def provider(source, requests=None):
    def respond(request):
        assert request.headers["x-tba-auth-key"] == "test-key"
        if requests is not None:
            requests.append(request)
        endpoint = request.url.path.rsplit("/", 1)[-1]
        body = json.dumps(source.get(endpoint, source["event"])).encode()
        etag = f'"{hashlib.sha256(body).hexdigest()}"'
        if request.headers.get("if-none-match") == etag:
            return httpx.Response(304)
        return httpx.Response(
            200,
            content=body,
            headers={"ETag": etag, "Last-Modified": "Sun, 01 Mar 2026 10:00:00 GMT"},
        )

    return TBAClient("test-key", transport=httpx.MockTransport(respond))


@pytest.fixture
def store(auth, source):
    _, _, sessions = auth
    key = source["event"]["key"]
    yield sessions.kw["bind"], sessions, source
    ids = [
        key,
        f"{key}_qm1",
        *[str(n) for n in range(98611, 98617)],
        *[f"{key}_{n}" for n in range(98611, 98617)],
    ]
    with sessions.begin() as db:
        db.execute(
            delete(ChangeRecord).where(ChangeRecord.envelope["id"].as_string().in_(ids))
        )
        db.execute(delete(ReferenceState).where(ReferenceState.record_id.in_(ids)))
        db.execute(delete(Match).where(Match.event_key == key))
        db.execute(delete(EventTeam).where(EventTeam.event_key == key))
        db.execute(delete(Event).where(Event.id == key))
        db.execute(delete(Team).where(Team.number.between(98611, 98616)))


def test_normalizes_provider_shapes_without_season_assumptions(source):
    result = snapshot(source)
    assert result.event["game_id"] == "opaque-game-id"
    assert result.event["event_type"] == "regional"
    assert result.memberships[0]["ranking_points"] == 12
    assert (
        result.matches[0]["score_breakdown"] == source["matches"][0]["score_breakdown"]
    )
    assert result.matches[0]["alliances"]["red"]["teamNumbers"] == [98611, 98612, 98613]
    assert result.matches[0]["alliances"]["red"]["futureFlag"] is True
    assert result.matches[0]["alliances"]["red"]["score"] is None
    assert "predicted_time" not in result.matches[0]
    assert result.matches[0]["scheduled_time"].tzinfo == UTC
    assert result.matches[0]["video_keys"] == ["video123"]
    source["event"].update(event_type=12345, event_type_string="Future Event Format")
    assert snapshot(source).event["event_type"] == "Future Event Format"
    source["teams"][0]["nickname"] = None
    assert snapshot(source).teams[0]["nickname"] == ""


def test_played_and_in_progress_states(source):
    match = source["matches"][0]
    match["actual_time"] = match["time"]
    assert snapshot(source).matches[0]["status"] == "onField"
    match["alliances"]["red"]["score"] = 100
    match["alliances"]["blue"]["score"] = 90
    match["winning_alliance"] = "red"
    assert snapshot(source).matches[0]["status"] == "played"
    assert snapshot(source).matches[0]["winning_alliance"] == "red"


@pytest.mark.parametrize(
    "case",
    [
        "event",
        "team",
        "duplicate",
        "rank",
        "match",
        "level",
        "alliance",
        "nan",
        "metadata",
    ],
)
def test_invalid_source_is_not_silently_defaulted(source, case):
    if case == "event":
        source["event"]["year"] = 2025
    elif case == "team":
        source["teams"][0]["team_number"] = 3
    elif case == "duplicate":
        source["teams"].append(source["teams"][0])
    elif case == "rank":
        source["rankings"]["rankings"][0]["team_key"] = "frc2"
    elif case == "match":
        source["matches"][0]["event_key"] = "2026other"
    elif case == "level":
        source["matches"][0]["comp_level"] = "future"
    elif case == "alliance":
        source["matches"][0]["alliances"]["red"]["team_keys"][0] = "frc3"
    elif case == "nan":
        source["matches"][0]["score_breakdown"]["bad"] = float("nan")
    else:
        source["rankings"]["extra_stats_info"] = ["invalid"]
    with pytest.raises(ValueError):
        snapshot(source)


def test_conditional_requests_reuse_bodies_and_require_a_cache(source):
    requests = []

    def respond(request):
        requests.append(request)
        if len(requests) > 1:
            assert request.headers["if-none-match"] == '"v1"'
            assert (
                request.headers["if-modified-since"] == "Sun, 01 Mar 2026 10:00:00 GMT"
            )
            return httpx.Response(304)
        return httpx.Response(
            200,
            json=source["event"],
            headers={"ETag": '"v1"', "Last-Modified": "Sun, 01 Mar 2026 10:00:00 GMT"},
        )

    with TBAClient("test-key", transport=httpx.MockTransport(respond)) as client:
        assert client.get("event/example") == client.get("event/example")
        assert len(requests) == 2
    with TBAClient(
        "test-key", transport=httpx.MockTransport(lambda r: httpx.Response(304))
    ) as client:
        with pytest.raises(ImportFailure, match="304"):
            client.get("event/example")


@pytest.mark.parametrize("status", [401, 404, 429, 500, 503])
def test_http_failures_are_not_empty_successes(status):
    with TBAClient(
        "test-key",
        transport=httpx.MockTransport(
            lambda r: httpx.Response(status, headers={"Retry-After": "120"})
        ),
    ) as client:
        with pytest.raises(ImportFailure, match=str(status)):
            client.get("event/example")
        if status in (429, 503):
            with pytest.raises(ImportFailure, match="delay"):
                client.get("event/example")


def test_retry_delay_and_invalid_json():
    assert retry_delay("120") == 120
    assert retry_delay("bad") == 60
    assert retry_delay(format_datetime(datetime(2099, 1, 1, tzinfo=UTC))) > 60
    with TBAClient(
        "test-key",
        transport=httpx.MockTransport(
            lambda r: httpx.Response(200, content=b"invalid")
        ),
    ) as client:
        with pytest.raises(ImportFailure, match="JSON"):
            client.get("event/example")


def test_transport_timeout_redirect_and_payload_limit():
    def timeout(request):
        raise httpx.ReadTimeout("timeout", request=request)

    for transport, message in (
        (httpx.MockTransport(timeout), "transport"),
        (
            httpx.MockTransport(
                lambda r: httpx.Response(
                    302, headers={"Location": "https://example.com"}
                )
            ),
            "302",
        ),
        (
            httpx.MockTransport(
                lambda r: httpx.Response(200, content=b"x" * (16 * 1024 * 1024 + 1))
            ),
            "16 MiB",
        ),
    ):
        with TBAClient("test-key", transport=transport) as client:
            with pytest.raises(ImportFailure, match=message):
                client.get("event/example")


def test_invalid_event_key_never_reaches_provider():
    def unexpected(request):
        pytest.fail("Unexpected provider request")

    with TBAClient("test-key", transport=httpx.MockTransport(unexpected)) as client:
        with pytest.raises(ImportFailure, match="event key"):
            client.snapshot("https://example.com/", "opaque-game-id")


def test_operator_command_uses_environment_key(store, monkeypatch, capsys):
    _, _, source = store
    key = source["event"]["key"]
    monkeypatch.setenv("TBA_API_KEY", "test-key")
    monkeypatch.setattr(
        "sys.argv", ["vscout", "import-tba", key, "--game-id", "opaque-game-id"]
    )
    monkeypatch.setattr("app.cli.TBAClient", lambda api_key: provider(source))
    main()
    output = capsys.readouterr()
    assert f"Imported {key}: 15 change-log records" in output.out
    assert "test-key" not in output.out + output.err


def test_import_atomicity_noops_and_preservation(store):
    engine, sessions, source = store
    key = source["event"]["key"]
    with provider(source) as client:
        assert import_event(engine, client, key, "opaque-game-id") == 15
        with sessions() as db:
            before = db.get(ChangeClock, 1).position
            timestamp = db.get(Match, f"{key}_qm1").updated_at
        assert import_event(engine, client, key, "opaque-game-id") == 0
        with sessions() as db:
            assert db.get(ChangeClock, 1).position == before
            assert db.get(Match, f"{key}_qm1").updated_at == timestamp
        normalized = snapshot(source)
        predicted = datetime(2026, 3, 1, 10, tzinfo=UTC)
        with sessions.begin() as db:
            upsert_reference(
                db,
                "eventTeam",
                {
                    **normalized.memberships[0],
                    "stats": {"futureEPA": {"x": 4}},
                    "stats_updated_at": predicted,
                    "pit_location": "A7",
                },
            )
            upsert_reference(
                db,
                "match",
                {
                    **normalized.matches[0],
                    "predicted_time": predicted,
                    "predicted_at": predicted,
                    "status": "futureNexusState",
                },
            )
        assert import_event(engine, client, key, "opaque-game-id") == 0
        source["rankings"]["rankings"] = None
        assert import_event(engine, client, key, "opaque-game-id") == 0
        with sessions() as db:
            membership = db.get(EventTeam, (key, 98611))
            assert membership.stats == {"futureEPA": {"x": 4}}
            assert membership.pit_location == "A7" and membership.rank == 1
            match = db.get(Match, f"{key}_qm1")
            assert match.predicted_at == predicted
            assert match.status == "futureNexusState"
        source["matches"][0]["alliances"]["red"]["score"] = 100
        source["matches"][0]["alliances"]["blue"]["score"] = 90
        assert import_event(engine, client, key, "opaque-game-id") == 1
        with sessions() as db:
            assert db.get(Match, f"{key}_qm1").status == "played"


def test_bad_batch_leaves_no_partial_event_or_logs_and_releases_lock(
    store, monkeypatch
):
    engine, sessions, source = store
    key = source["event"]["key"]
    with sessions() as db:
        before = db.get(ChangeClock, 1).position
    original = upsert_reference

    def fail(db, entity, values):
        if entity == "match":
            raise RuntimeError("Simulated failure")
        return original(db, entity, values)

    with provider(source) as client:
        with monkeypatch.context() as patch:
            patch.setattr("app.tba.upsert_reference", fail)
            with pytest.raises(RuntimeError):
                import_event(engine, client, key, "opaque-game-id")
        with sessions() as db:
            assert db.get(Event, key) is None
            assert db.get(ChangeClock, 1).position == before
        assert import_event(engine, client, key, "opaque-game-id") == 15


def test_failed_fetch_leaves_existing_data_intact(store):
    engine, sessions, source = store
    key = source["event"]["key"]
    with provider(source) as client:
        import_event(engine, client, key, "opaque-game-id")
    source["event"]["name"] = "Should not be saved"
    source["matches"][0]["event_key"] = "2026wrong"
    with provider(source) as client, pytest.raises(ImportFailure):
        import_event(engine, client, key, "opaque-game-id")
    with sessions() as db:
        assert db.get(Event, key).name == "Test Regional"
        assert db.get(Event, key).rev == 1


def test_overlapping_import_is_rejected_before_fetch_without_locking_clock(store):
    engine, sessions, source = store
    key = source["event"]["key"]
    entered, release = ThreadEvent(), ThreadEvent()

    class SlowClient:
        def snapshot(self, event_key, game_id):
            entered.set()
            assert release.wait(5)
            return snapshot(source)

    with ThreadPoolExecutor(max_workers=1) as pool:
        job = pool.submit(import_event, engine, SlowClient(), key, "opaque-game-id")
        try:
            assert entered.wait(5)
            with sessions.begin() as db:
                db.execute(
                    select(ChangeClock).with_for_update(nowait=True)
                ).scalar_one()
            with (
                provider(source) as client,
                pytest.raises(ImportFailure, match="running"),
            ):
                import_event(engine, client, key, "opaque-game-id")
        finally:
            release.set()
        assert job.result(timeout=5) == 15


def test_absent_rows_are_retained_not_inferred_as_deletions(store):
    engine, sessions, source = store
    key = source["event"]["key"]
    with provider(source) as client:
        import_event(engine, client, key, "opaque-game-id")
        source.update(teams=[], matches=[], rankings=None)
        assert import_event(engine, client, key, "opaque-game-id") == 0
    with sessions() as db:
        assert db.get(Match, f"{key}_qm1") is not None
        assert db.get(EventTeam, (key, 98611)) is not None
