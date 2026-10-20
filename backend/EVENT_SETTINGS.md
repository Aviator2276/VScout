# Event settings — requirements sections 3.4, 5.3, 6, and 7.3

Migration `0010` adds the per-event settings record and an event binding for guest
session families. The only new HTTP write is the originally requested
`PUT /api/v1/events/{eventKey}/settings`. Reads use `/sync/changes` with the event
scope and entity `eventSettings`; no extra browse endpoint was added.

## Lifecycle and writes

Creating an event through the reference write service also creates settings at
revision 1, with `scoutingOpen: true`, `followedPicklistId: null`, and disabled guest
access. Existing legacy events initialize settings on first settings bootstrap or
write. A reference re-import never resets admin configuration. Deleting an event
through the service emits a settings tombstone in the same transaction; recreation
advances beyond the deleted settings revision instead of resetting to 1.

The write request is `{baseRev, record}` and requires a live admin bearer session,
`X-Client-Version`, and a UUID `Idempotency-Key`. A stale revision returns
409 `rev_conflict` with the full current settings record. Each accepted write
increments revision once and publishes a full event-scoped change envelope with
actorId and opId. Replaying the same operation neither writes nor revokes twice.
Settings updates, guest-session revocation, the change log, and response replay
storage commit together; failures roll back all of them.

The submitted record merges top-level fields into current configuration. This
preserves unmentioned/unknown fields and, critically, preserves `guestAccess` when
queued offline preferences omit it. Nested values are opaque replacements.
`followedPicklistId` may be null; other known nonnullable configuration fields
reject null. Record identity, revision, timestamp, and event scope are server-owned
and cannot be changed by body metadata.

Recommender bounds, weights, booleans, IDs, and known general fields are validated
against frontend wire shapes. Unknown JSON configuration is preserved. Nonfinite
numbers are rejected; ordinary configuration is limited to 128 KiB.
Game-specific override schemas and picklist existence checks remain pending with
those features: overrides currently receive JSON validation only, while followed
picklists are stored as opaque ID pointers, not copied lists.

## Guest configuration and invalidation

`guestAccess` accepts `{enabled, code}`. Codes are exactly six ASCII characters
from `23456789ABCDEFGHJKLMNPQRSTUVWXYZ`; lowercase is normalized to uppercase.
Enabled access requires a code. Two enabled events cannot use the same code:
conflicts return 409 `guest_code_taken`. A PostgreSQL partial unique index enforces
this as well as the serialized application check. Disabled events may retain
identical codes.

`rotatedAt` is controlled by the server and changes when the normalized code
changes, including clearing it. A client-provided timestamp is ignored. Case-only
changes neither rotate the code nor revoke sessions. Disabling access or changing
the code revokes every guest refresh family bound to that event, without touching
other events or ordinary account sessions. Existing HTTP access tokens fail live
session validation immediately afterward.

**This does not implement guest login yet.** `POST /auth/guest` is still absent,
`capabilities.guestLogin` remains false, and sync still denies guest readers.
Enabling the stored setting does not yet grant public access. Tests provision
synthetic guest families to verify revocation; no guest login success is claimed.
The eventual guest-login path must set `refresh_sessions.guest_event_key` and
coordinate with the change clock/settings transaction before issuing credentials.
MQTT forceLogout and push-subscription deletion also remain pending.

Event deletion cascades bound guest families, invalidating their tokens. Migration
downgrade revokes bound families before dropping their event binding so they cannot
silently become unscoped sessions. Downgrading also loses event settings; back up
before doing so.

## Operational boundary

The operator TBA import now uses this lifecycle (see `IMPORTS.md`); scheduled
provider jobs remain pending. No temporary public seed endpoints were added.
Alliance-board initialization is also still pending; event settings alone do not
claim that the event is fully usable by the production PWA. Self-service password
changes remain deferred.
