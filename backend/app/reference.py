from app.auth import iso


def timestamp(value):
    return iso(value) if value is not None else None


def revision(row, key):
    return {"id": key, "rev": row.rev, "updatedAt": iso(row.updated_at)}


def event_payload(row):
    return {
        **revision(row, row.id),
        "name": row.name,
        "year": row.year,
        "gameId": row.game_id,
        "eventType": row.event_type,
        "startDate": row.start_date.isoformat(),
        "endDate": row.end_date.isoformat(),
        "timezone": row.timezone,
    }


def team_payload(row):
    return {
        **revision(row, str(row.number)),
        "teamNumber": row.number,
        "nickname": row.nickname,
        "city": row.city,
        "rookieYear": row.rookie_year,
    }


def event_team_payload(row):
    return {
        **revision(row, f"{row.event_key}_{row.team_number}"),
        "eventKey": row.event_key,
        "teamNumber": row.team_number,
        "rank": row.rank,
        "record": row.record,
        "rankingPoints": row.ranking_points,
        "pitLocation": row.pit_location,
        "stats": row.stats,
        "statsUpdatedAt": timestamp(row.stats_updated_at),
    }


def match_payload(row):
    return {
        **revision(row, row.id),
        "eventKey": row.event_key,
        "compLevel": row.comp_level,
        "setNumber": row.set_number,
        "matchNumber": row.match_number,
        "scheduledTime": timestamp(row.scheduled_time),
        "predictedTime": timestamp(row.predicted_time),
        "predictedAt": timestamp(row.predicted_at),
        "actualTime": timestamp(row.actual_time),
        "alliances": row.alliances,
        "status": row.status,
        "winningAlliance": row.winning_alliance,
        "scoreBreakdown": row.score_breakdown,
        "videoKeys": row.video_keys,
    }
