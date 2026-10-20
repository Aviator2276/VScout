# External imports — first TBA slice (requirements section 11)

The operator command imports TBA event metadata, teams, rankings, and matches into
the existing reference tables and transactional change log. No new public API or
temporary seed route was added. No migration is needed for this slice.

## Run

Apply migrations first. Put `TBA_API_KEY` in the protected backend environment
(or a noncommitted, permission-restricted `.env`), never in command arguments.

From `backend/`:

```sh
uv run vscout import-tba 2026casj --game-id 2026-rebuilt
# Or in the deployed stack, after configuring TBA_API_KEY and recreating api:
docker compose -f compose.yaml -f compose.auth.yaml exec -T api \
  vscout import-tba 2026casj --game-id 2026-rebuilt
```

Use the event's actual game-module ID. The importer deliberately requires it rather
than guessing a season or advertising a scouting schema. The example is not a
claim that that event or the live provider has been verified.

Success prints the number of appended change-log records, including initial event
settings. Identical tracked data prints zero. Failures exit nonzero; provider
response bodies and authentication headers are not printed. Tests use synthetic
provider responses and disposable PostgreSQL, not live TBA credentials.

## Fetch, normalize, commit

The fixed HTTPS TBA v3 origin is used with an auth header, TLS verification,
redirects disabled, HTTP-operation timeouts of 20 seconds, and a 16 MiB decoded
body limit per endpoint. All four responses are fetched and normalized before
acquiring the change clock. A cross-process PostgreSQL advisory lock prevents
overlapping TBA fetch/apply runs, including stale responses overwriting newer
imports. It holds a connection, not a reference-row or change-clock lock, during
network requests. Overlapping commands fail rather than queue stale fetches.

The entire batch commits in one transaction/savepoint through
`reference_writes.py`. Failure leaves no partial event, default settings, teams,
matches, revisions, or log entries. Normal account/scouting writers may run while
the provider is being fetched. Under the clock, source-owned fields are merged
with the latest other-provider fields, not copies read before the fetch.

- Team keys, event identity/year, match keys, dates/timezones, competition levels,
  alliance membership, and rank references are validated. Inconsistent provider
  snapshots fail the batch instead of inventing missing teams.
- Known TBA event-type codes map to the wire categories. Unknown types retain
  their raw `event_type_string`; unsupported competition levels fail explicitly
  because the existing match contract cannot represent them.
- Score breakdown JSON is preserved without season-field interpretation.
  Alliance extras are retained alongside normalized team/surrogate/DQ numbers.
- An unplayed score of -1 becomes null, never zero. Both published alliance scores
  mean played; an actual start without results means onField. YouTube video IDs
  populate `videoKeys`; other video types are not misrepresented as YouTube IDs.
- A missing nickname becomes the wire-compatible empty label, not an invented
  name. Nullable city/rookie-year values remain null.
- Ranking points are read only from explicitly named "Ranking Points" metadata,
  preferring extra statistics over sort order. The first sort value is **not**
  assumed to be ranking points. W/L/T records and ranking positions are projected.
- Unavailable/null rankings preserve existing ranks; an explicit empty rankings
  list clears ranks for the returned roster.
- Statbotics stats/freshness and Nexus pit locations, predictions, and prediction
  freshness are preserved. TBA's own predicted_time is intentionally not used as
  a fresh Nexus estimate. Unplayed matches also preserve Nexus queue/unknown
  status while TBA has no actual start or results.
- Event settings survive re-imports. Missing matches or teams are not inferred as
  deletions, and older events remain available. Authoritative removal handling
  needs a separate reconciliation policy before any destructive import is added.

## HTTP caching and backoff boundary

A reusable `TBAClient` keeps response bodies plus ETag/Last-Modified validators,
with up to 128 entries and 32 MiB of source JSON (parsed objects add overhead).
304 responses reuse and revalidate their full cached bodies, so a failed database
commit never causes a later conditional request to skip unapplied data.
Cache-Control no-store responses are not retained.

429 and 503 stop the batch. Retry-After seconds and HTTP dates establish a delay
on that client; malformed/missing values use 60 seconds. There is no automatic
retry loop. **The command is one-shot:** its cache and cooldown do not survive
process exit. Operators must honor the reported delay before running it again.
The future scheduler must reuse clients or persist cache/backoff state; invoking
this command repeatedly does not provide cross-process HTTP caching.

## Still pending

This is not the completed background import system. Scheduled cadence selection,
durable job health, Statbotics and Nexus adapters, MQTT publication, importFailed
admin alerts, and the >50-record control-resync fan-out rule remain unimplemented.
Changes currently reach clients through HTTP sync only; no per-record MQTT
publication or bulk resync is falsely claimed. Full PWA event bootstrap still
requires the remaining entities, and alliance-board initialization is pending.
