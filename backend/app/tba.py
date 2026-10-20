import json
import re
from collections import OrderedDict
from dataclasses import dataclass
from datetime import UTC, date, datetime
from email.utils import parsedate_to_datetime
from time import monotonic
from typing import Annotated, Any
from zoneinfo import ZoneInfo

import httpx
from pydantic import BaseModel, ConfigDict, Field, TypeAdapter
from sqlalchemy import text

from app.change_log import lock_clock
from app.db import make_sessions
from app.models import EventTeam, Match
from app.reference_writes import upsert_reference

EVENT_KEY = re.compile(r"[0-9]{4}[a-z0-9]{1,44}", re.ASCII)
TEAM_KEY = re.compile(r"frc([1-9][0-9]{0,4})", re.ASCII)
IMPORT_LOCK = 874320119
EVENT_TYPES = {
    0: "regional",
    1: "district",
    2: "dcmp",
    3: "cmp",
    4: "cmp",
    5: "dcmp",
    99: "offseason",
    100: "offseason",
}
Positive = Annotated[int, Field(ge=1, le=2147483647, strict=True)]


class ImportFailure(Exception):
    pass


class SourceModel(BaseModel):
    model_config = ConfigDict(extra="allow", strict=True)


class SourceEvent(SourceModel):
    key: str
    name: str = Field(min_length=1, max_length=256)
    year: int
    event_type: int
    event_type_string: str = Field(min_length=1, max_length=64)
    start_date: str
    end_date: str
    timezone: str = Field(min_length=1, max_length=128)


class SourceTeam(SourceModel):
    key: str
    team_number: int = Field(ge=1, le=99999)
    nickname: str | None = Field(max_length=256)
    city: str | None = Field(default=None, max_length=256)
    rookie_year: int | None = Field(default=None, ge=0, le=9999)


class SourceAlliance(SourceModel):
    team_keys: list[str] = Field(max_length=4)
    surrogate_team_keys: list[str] = Field(default_factory=list)
    dq_team_keys: list[str] = Field(default_factory=list)
    score: int = Field(ge=-1)


class SourceMatch(SourceModel):
    key: str
    event_key: str
    comp_level: str
    set_number: Positive
    match_number: Positive
    time: int | None
    actual_time: int | None
    alliances: dict[str, SourceAlliance]
    winning_alliance: str
    score_breakdown: dict[str, Any] | None
    videos: list[dict[str, Any]] = Field(default_factory=list)


class Record(SourceModel):
    wins: int = Field(ge=0)
    losses: int = Field(ge=0)
    ties: int = Field(ge=0)


class Ranking(SourceModel):
    team_key: str
    rank: Positive
    record: Record | None = None
    extra_stats: list[float] = Field(default_factory=list)
    sort_orders: list[float] = Field(default_factory=list)


class RankingInfo(SourceModel):
    name: str


class Rankings(SourceModel):
    rankings: list[Ranking] | None
    extra_stats_info: list[RankingInfo] | None = None
    sort_order_info: list[RankingInfo] | None = None


@dataclass
class Snapshot:
    event: dict
    teams: list[dict]
    memberships: list[dict]
    matches: list[dict]


def team_number(key):
    match = TEAM_KEY.fullmatch(key)
    if not match:
        raise ValueError("Invalid TBA team key")
    return int(match[1])


def epoch(value):
    return datetime.fromtimestamp(value, UTC) if value is not None else None


def normalize_snapshot(event_key, game_id, event, teams, rankings, matches):
    if not EVENT_KEY.fullmatch(event_key) or not 1 <= len(game_id) <= 40:
        raise ValueError("Invalid event key or game ID")
    json.dumps([event, teams, rankings, matches], allow_nan=False)
    source = SourceEvent.model_validate(event)
    if source.key != event_key or source.year != int(event_key[:4]):
        raise ValueError("TBA event identity mismatch")
    start, end = (
        date.fromisoformat(source.start_date),
        date.fromisoformat(source.end_date),
    )
    if end < start:
        raise ValueError("Invalid event dates")
    ZoneInfo(source.timezone)
    normalized_event = {
        "id": event_key,
        "name": source.name,
        "year": source.year,
        "game_id": game_id,
        "event_type": EVENT_TYPES.get(source.event_type, source.event_type_string),
        "start_date": start,
        "end_date": end,
        "timezone": source.timezone,
    }
    normalized_teams = []
    numbers = set()
    for team in TypeAdapter(list[SourceTeam]).validate_python(teams):
        number = team_number(team.key)
        if number != team.team_number or number in numbers:
            raise ValueError("Duplicate or inconsistent TBA team")
        numbers.add(number)
        normalized_teams.append(
            {
                "number": number,
                "nickname": team.nickname if team.nickname is not None else "",
                "city": team.city,
                "rookie_year": team.rookie_year,
            }
        )
    ranked = {}
    ranking_document = (
        Rankings.model_validate(rankings) if rankings is not None else None
    )
    ranking_rows = ranking_document.rankings if ranking_document else None
    if ranking_rows is not None:
        for ranking in ranking_rows:
            number = team_number(ranking.team_key)
            if number not in numbers or number in ranked:
                raise ValueError("Ranking has unknown or duplicate team")
            points = None
            for metadata, values in (
                ("extra_stats_info", ranking.extra_stats),
                ("sort_order_info", ranking.sort_orders),
            ):
                for index, info in enumerate(getattr(ranking_document, metadata) or []):
                    if points is None and info.name == "Ranking Points":
                        if index >= len(values):
                            raise ValueError("Ranking points metadata has no value")
                        points = values[index]
            ranked[number] = {
                "rank": ranking.rank,
                "record": ranking.record.model_dump() if ranking.record else None,
                "ranking_points": points,
            }
    memberships = [
        {
            "event_key": event_key,
            "team_number": number,
            **ranked.get(
                number,
                {}
                if ranking_rows is None
                else {"rank": None, "record": None, "ranking_points": None},
            ),
        }
        for number in sorted(numbers)
    ]
    normalized_matches, keys = [], set()
    for match in TypeAdapter(list[SourceMatch]).validate_python(matches):
        if match.comp_level not in ("qm", "ef", "qf", "sf", "f"):
            raise ValueError("Unsupported TBA competition level")
        suffix = (
            str(match.match_number)
            if match.comp_level == "qm"
            else f"{match.set_number}m{match.match_number}"
        )
        expected = f"{event_key}_{match.comp_level}{suffix}"
        if (
            match.event_key != event_key
            or match.key != expected
            or match.key in keys
            or len(match.key) > 80
        ):
            raise ValueError("Duplicate or inconsistent TBA match")
        if match.comp_level == "qm" and match.set_number != 1:
            raise ValueError("Invalid qualification set")
        keys.add(match.key)
        if set(match.alliances) != {"red", "blue"} or match.winning_alliance not in (
            "",
            "red",
            "blue",
        ):
            raise ValueError("Invalid TBA alliances")
        alliances, participants = {}, set()
        for color, alliance in match.alliances.items():
            teams_in_match = [team_number(key) for key in alliance.team_keys]
            surrogates = [team_number(key) for key in alliance.surrogate_team_keys]
            dqs = [team_number(key) for key in alliance.dq_team_keys]
            if (
                len(set(teams_in_match)) != len(teams_in_match)
                or participants.intersection(teams_in_match)
                or not set(teams_in_match) <= numbers
                or not set(surrogates + dqs) <= set(teams_in_match)
            ):
                raise ValueError("Invalid match team references")
            participants.update(teams_in_match)
            alliances[color] = {
                **alliance.model_dump(),
                "teamNumbers": teams_in_match,
                "surrogates": surrogates,
                "dqs": dqs,
                "score": None if alliance.score == -1 else alliance.score,
            }
        played = all(alliance.score >= 0 for alliance in match.alliances.values())
        video_keys = []
        for video in match.videos:
            if not isinstance(video.get("type"), str) or not isinstance(
                video.get("key"), str
            ):
                raise ValueError("Invalid TBA video")
            if video["type"] == "youtube":
                video_keys.append(video["key"])
        normalized_matches.append(
            {
                "id": match.key,
                "event_key": event_key,
                "comp_level": match.comp_level,
                "set_number": match.set_number,
                "match_number": match.match_number,
                "scheduled_time": epoch(match.time),
                "actual_time": epoch(match.actual_time),
                "alliances": alliances,
                "status": "played"
                if played
                else "onField"
                if match.actual_time is not None
                else "scheduled",
                "winning_alliance": match.winning_alliance or None,
                "score_breakdown": match.score_breakdown,
                "video_keys": sorted(set(video_keys)),
            }
        )
    return Snapshot(normalized_event, normalized_teams, memberships, normalized_matches)


def retry_delay(value):
    try:
        seconds = int(value)
    except ValueError:
        try:
            when = parsedate_to_datetime(value)
            if when.tzinfo is None:
                when = when.replace(tzinfo=UTC)
            seconds = int((when - datetime.now(UTC)).total_seconds())
        except (ValueError, TypeError, OverflowError):
            seconds = 60
    return max(1, seconds)


class TBAClient:
    def __init__(self, api_key, *, transport=None):
        if not api_key:
            raise ValueError("TBA_API_KEY is required")
        self.client = httpx.Client(
            base_url="https://www.thebluealliance.com/api/v3/",
            headers={"X-TBA-Auth-Key": api_key},
            timeout=20,
            follow_redirects=False,
            transport=transport,
        )
        self.cache = OrderedDict()
        self.cache_bytes = 0
        self.next_request_at = 0

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.client.close()

    def get(self, path):
        if monotonic() < self.next_request_at:
            raise ImportFailure("TBA Retry-After delay is still active")
        cached = self.cache.get(path)
        headers = cached[0] if cached else {}
        try:
            with self.client.stream("GET", path, headers=headers) as response:
                if response.status_code == 304 and cached:
                    return cached[1]
                if response.status_code in (429, 503):
                    delay = retry_delay(response.headers.get("retry-after", "60"))
                    self.next_request_at = monotonic() + delay
                    raise ImportFailure(
                        f"TBA returned HTTP {response.status_code}; "
                        f"retry after {delay} seconds"
                    )
                if response.status_code != 200:
                    raise ImportFailure(
                        f"TBA returned HTTP {response.status_code}; import aborted"
                    )
                body = bytearray()
                for chunk in response.iter_bytes():
                    body.extend(chunk)
                    if len(body) > 16 * 1024 * 1024:
                        raise ImportFailure("TBA response exceeded 16 MiB")
                data = json.loads(body)
                validators = {}
                if response.headers.get("etag"):
                    validators["If-None-Match"] = response.headers["etag"]
                if response.headers.get("last-modified"):
                    validators["If-Modified-Since"] = response.headers["last-modified"]
                if cached:
                    self.cache_bytes -= self.cache.pop(path)[2]
                if (
                    validators
                    and "no-store"
                    not in response.headers.get("cache-control", "").lower()
                ):
                    self.cache[path] = validators, data, len(body)
                    self.cache_bytes += len(body)
                while len(self.cache) > 128 or self.cache_bytes > 32 * 1024 * 1024:
                    self.cache_bytes -= self.cache.popitem(last=False)[1][2]
                return data
        except (httpx.HTTPError, ValueError, RecursionError) as exc:
            raise ImportFailure(
                "TBA transport or JSON failure; import aborted"
            ) from exc

    def snapshot(self, event_key, game_id):
        if not EVENT_KEY.fullmatch(event_key) or not 1 <= len(game_id) <= 40:
            raise ImportFailure("Invalid event key or game ID")
        path = f"event/{event_key}"
        try:
            return normalize_snapshot(
                event_key,
                game_id,
                self.get(path),
                self.get(f"{path}/teams"),
                self.get(f"{path}/rankings"),
                self.get(f"{path}/matches"),
            )
        except (ValueError, KeyError, TypeError, OverflowError, RecursionError) as exc:
            raise ImportFailure(
                "TBA payload failed validation; import aborted"
            ) from exc


def apply_snapshot(db, snapshot):
    with db.begin_nested():
        return _apply_snapshot(db, snapshot)


def _apply_snapshot(db, snapshot):
    clock = lock_clock(db)
    before = clock.position
    upsert_reference(db, "event", snapshot.event)
    for team in snapshot.teams:
        upsert_reference(db, "team", team)
    for values in snapshot.memberships:
        existing = db.get(
            EventTeam,
            (values["event_key"], values["team_number"]),
            populate_existing=True,
        )
        preserved = (
            {
                field: getattr(existing, field)
                for field in (
                    "stats",
                    "stats_updated_at",
                    "pit_location",
                    "rank",
                    "record",
                    "ranking_points",
                )
            }
            if existing
            else {}
        )
        upsert_reference(db, "eventTeam", {**preserved, **values})
    for values in snapshot.matches:
        existing = db.get(Match, values["id"], populate_existing=True)
        merged = dict(values)
        if existing:
            merged.update(
                predicted_time=existing.predicted_time,
                predicted_at=existing.predicted_at,
            )
            if merged["status"] == "scheduled" and existing.status not in (
                "scheduled",
                "played",
            ):
                merged["status"] = existing.status
        upsert_reference(db, "match", merged)
    return clock.position - before


def import_event(engine, client, event_key, game_id):
    with engine.connect() as connection:
        acquired = connection.scalar(
            text("SELECT pg_try_advisory_lock(:key)"), {"key": IMPORT_LOCK}
        )
        connection.commit()
        if not acquired:
            raise ImportFailure("Another TBA import is running")
        try:
            snapshot = client.snapshot(event_key, game_id)
            with make_sessions(engine).begin() as db:
                return apply_snapshot(db, snapshot)
        finally:
            connection.execute(
                text("SELECT pg_advisory_unlock(:key)"), {"key": IMPORT_LOCK}
            )
            connection.commit()
