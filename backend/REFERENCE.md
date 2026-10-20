# Reference-data implementation

This work implements the original requirements in sections 5.1 (reference
entities), 6.1 (transactional change log), and 11 (unchanged-import handling).
The supplemental `/events`, `/teams`, and event-scoped browse endpoints have been
removed: they were not requested. Records will be delivered through the specified
`GET /sync/changes`, now implemented for these four entities (see `SYNC.md`).

## Storage and identity — migration 0006

| Table | Identity | Scope | Data |
|---|---|---|---|
| events | TBA event key, e.g. `2026casj` | global | Name, season, opaque game ID, type, dates, timezone |
| teams | Integer team number | global | Nickname, city, rookie year |
| event_teams | `(event_key, team_number)` | event | Rank, record, ranking points, pit location, opaque metrics and freshness |
| matches | TBA match key | event | Competition stage, schedule/estimates, alliances, results, videos |

Every record has a positive revision and timezone-aware timestamp. The serializers
in `app/reference.py` produce the frontend's wire shapes with UTC millisecond
`updatedAt`. Teams use string-number IDs; event-team IDs are
`${eventKey}_${teamNumber}`. Event keys are capped at 48 characters so composed IDs
fit the frontend's generic record-ID limit. Match keys are capped at 80 characters.

Database constraints enforce event-key/year agreement, date order, valid team
numbers, positive revisions/ranks, unique membership, supported competition
levels, and canonical match-key identity. Qualifications use set 1 and
`<event>_qm<number>`; playoffs use `<event>_<level><set>m<number>`. Foreign keys
prevent orphan references and restrict parent deletion; there is no deletion API.

Season-specific stats and score breakdowns stay opaque JSON. Unknown event-type
and match-status strings are preserved, not silently defaulted. Alliance JSON
preserves source fields; nested shape and team-reference validation belong to the
future provider adapters. Game IDs do not advertise scouting-schema support.

## Transactional writes and log — migration 0007

`app/reference_writes.py` exposes internal `upsert_reference` and
`delete_reference` functions for these four entities. These are not HTTP endpoints
or import commands. Call them within the caller's SQLAlchemy transaction using
normalized ORM column names. Upserts are full replacements, not patches: optional
fields omitted from input become null or their declared default. Revision and
timestamp fields cannot be supplied by callers. Datetimes must be timezone-aware;
non-JSON values and nonfinite JSON numbers are rejected during content hashing.

- Canonical full-record content hashing ignores revision/timestamp metadata and
  dictionary key order. An unchanged tracked record produces no write, timestamp
  update, revision bump, or log entry.
- A changed record increments its revision exactly once and appends a full
  `ChangeEnvelope` in the same transaction. Actor and operation IDs are included
  when supplied; imports normally omit both.
- Deletes append a tombstone without data. Deleting an absent record is a no-op.
  Recreating a natural key advances beyond the deleted revision; it never resets
  to revision 1. Parent foreign-key restrictions still apply.
- A retained `reference_states` row tracks the latest revision, content hash, and
  envelope, including tombstones. Edits or deletes made outside the service after
  tracking starts are rejected rather than silently bypassing the log.
- Each service call uses a savepoint. An error rolls back that mutation and its
  log/state changes even if a batch caller catches the exception. The service
  never commits the caller's transaction. Aborting the outer transaction rolls
  back the whole batch.

Event upserts now initialize `eventSettings` without overwriting existing admin
configuration; event deletion emits its tombstone and retains its revision floor
in `reference_states`. For this settings entity, that row is a deletion floor, not
a content hash of the current live settings. See `EVENT_SETTINGS.md` for lifecycle
and guest-session implications. The shared clock and envelope append helpers live
in `app/change_log.py`.

### Commit ordering

`change_clock` contains one transactional counter row. Writers lock it before
reading/mutating reference records and hold the lock until the outer transaction
ends. `change_records.position` is assigned from that counter, **not** a database
sequence: a later writer cannot commit a higher visible position while an earlier
writer is still pending. Counter increments roll back on failure. The log stores
`scope` alongside the globally ordered position, as permitted by section 6.1.

This deliberately serializes the single team's reference-import transactions.
Fetch provider data before opening the write transaction; do not perform network
calls while holding the clock. Future writers that need both an idempotency lock
and the change clock must take the idempotency lock first and the clock before
any reference-row lock or mutation.

### Existing records and retention

An existing untracked reference row is registered on its first service upsert.
If unchanged, registration appends its current revision without incrementing it.
The sync bootstrap reads actual live reference tables under the change-clock
barrier, including untracked rows; it does not rely on incomplete reference-state
coverage. Later updates/deletes must use this service to produce deltas.
Migration 0007 itself does not backfill reference-state rows.

No pruning is enabled: history and tombstones are retained indefinitely, satisfying
the minimum 30-day retention. Sync cursor tokens have their own expiry. Later pruning
must preserve revision history and record an expiry boundary before deleting log
rows. Never use test cleanup patterns against production data.

## Remaining original requirements

Section 6's `/sync/changes` now serves these four reference entities with scoped
cursors, stable bootstrap pages, commit-ordered deltas, and expiry; see `SYNC.md`.
Directory and user/team settings sync are also implemented, and admin endpoints
now append directory/private-settings changes (see `SETTINGS.md`). Guest scoping,
MQTT fan-out/outbox, Statbotics/Nexus adapters, scheduled imports, and scouting
write endpoints remain unimplemented. The first TBA operator import is now
available; see `IMPORTS.md`.

Self-service password changes remain deferred by the owner. There is no temporary
seed/browse API. Fresh deployments have empty reference tables; the operator TBA
command can populate them, but complete production sync still needs more entities. Downgrading 0007 loses log/revision
history; downgrading 0006 also destroys reference data. Back up first.
