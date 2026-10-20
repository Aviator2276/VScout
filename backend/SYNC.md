# Scoped sync — requirements sections 6.1 and 6.2

Migration `0008` adds persisted bootstrap snapshots. The only new public endpoint
is the originally specified `GET /api/v1/sync/changes`; supplemental browse routes
remain removed.

## Implemented scope

| scope | Supported entities |
|---|---|
| global | event, team, user, teamSettings |
| user | userSettings (authenticated caller only) |
| event:<eventKey> | eventTeam, match, eventSettings |

Active admin/scouter accounts can read these shared reference records. Every
request, including cursor replay, authenticates its current session and requires
a supported `X-Client-Version`. Guests are denied until event-specific guest
authorization exists. The user wire scope resolves internally to the caller's ID;
other users' settings never match its snapshot or delta queries. Unsupported
entities are explicitly rejected with 422, not silently omitted. See `SETTINGS.md`
for directory projections, settings writes, and admin change-log integration.
Event configuration and its remaining guest-access limits are in `EVENT_SETTINGS.md`.

This is **not yet complete PWA sync**: scouting, private notes,
messaging, guest scoping, and audience-shrink handling
still need their respective models, writers, and authorization. No optional
capabilities or game schemas are advertised.

## Wire contract

Query parameters:
- `scope`: required, as above.
- `entities`: required, comma-separated names, no duplicates.
- `cursors`: JSON object mapping entity names to opaque strings. Missing/empty
  cursors bootstrap that entity. JSON is the supported encoding; base64url is not
  needed by the existing frontend adapter.
- `limit`: total envelopes across all requested entities; default 500, max 2000.

Responses contain `changes, cursors, hasMore, serverTime`. Upserts carry full
records; tombstones omit data. Empty scopes/entities return empty changes and a
usable cursor. Unknown event scopes return 404 unless retained event-scoped log
history exists; this lets clients drain tombstones after an event is removed.

Malformed cursors or wrong user/scope/entity bindings return 422
`validation_failed`. Expired cursors, expired/missing snapshots, or a cursor ahead
of the current database watermark (for example after backup restoration) return
410 `cursor_expired`; discard that scope's cursors and bootstrap again. No reads
mutate existing reference records or their revisions. Missing user/event settings
are initialized before the bootstrap watermark, including their initial log entry.

## Bootstrap correctness

For every missing entity cursor, the initial request acquires the same change-clock
row lock as reference writers. It captures the committed watermark **before**
materializing the current live rows in stable natural-key order. Snapshot header
and full envelopes are committed atomically. This reads the actual reference
tables, so existing untracked rows are included without needing a separate backfill
endpoint or exposing an incomplete bootstrap.

The lock is held only through initial snapshot creation, not across HTTP pages.
Later pages read immutable snapshot rows. Updates, insertions before a consumed
key, and deletes during paging cannot alter or omit those rows. Completed
bootstrap cursors point back to the pre-snapshot watermark, so the following delta
request replays every intervening committed change. Replayed envelopes with old
revisions are harmless by the original contract.

Snapshots live in PostgreSQL, not API-process memory. A restart or lost page
response does not invalidate an unexpired snapshot. Snapshot IDs and offsets are
inside opaque cursors; there is no separate snapshot endpoint. Each bootstrap has
24 hours to finish, after which it must restart. Snapshots are retained until expiry
even after the last page so an older page can be retried safely.

When bootstrapping multiple entities, pages visit entity names in stable order and
share the response-wide limit. Existing delta cursors are held while any requested
entity bootstraps. Once bootstrap finishes, deltas are drained in commit order.
`hasMore` remains true if snapshot rows or known deltas remain.

## Delta correctness and cursors

Delta queries capture the current committed clock watermark and select only
matching scope/entity entries after each entity's cursor through that watermark,
ordered by log position. A limited page advances positions only through the last
returned change. A fully drained page can advance to the captured watermark.
The transactional writer clock prevents a slower writer from committing a lower
position after a client has already moved past it.

Cursors are authenticated/encrypted with the existing deployment Fernet
`refresh.key`, with a distinct `sync-v1` purpose and explicit user/scope/entity
binding. They contain no bearer credentials. Keep that key stable across API
restarts and deployments. Rotating/loss of the key invalidates old tokens; key
rotation orchestration remains unimplemented.

Delta cursors expire 30 days after issuance; each successful poll returns renewed
cursors. The log itself is still retained indefinitely, including delete
tombstones, exceeding the contract's 30-day minimum. Log pruning must not be enabled
until a retained-position floor is implemented; snapshot cleanup does not prune
the log or revision state.

## Operations

Run snapshot cleanup hourly, from `backend/`:

```sh
uv run vscout prune-sync
# Or deployed with auth:
docker compose -f compose.yaml -f compose.auth.yaml exec -T api vscout prune-sync
```

Only expired snapshot headers/items are removed. Page reads hold a shared header
lock so cleanup cannot delete their snapshot mid-page. User deletion also cascades
snapshot storage. Monitor disk usage: each new bootstrap materializes its requested
reference records for up to 24 hours; repeated no-cursor retries create new snapshots.
Initial snapshots serialize briefly with reference writes. The integration suite
exercises a 6,003-record bootstrap, not a production load benchmark.

All future reference ingestion must use `reference_writes.py`, not raw table
updates, so paging-time changes have corresponding deltas. The operator TBA import
now uses that service (`IMPORTS.md`); scheduled jobs and other provider adapters
remain pending. Self-service password changes remain deferred.
