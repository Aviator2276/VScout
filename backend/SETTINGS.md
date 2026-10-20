# User directory and settings — requirements 3.3, 5.4, 5.6, and 6

Migration `0009` creates the global team-settings singleton at revision 1 with an
unset team number. Existing user/settings tables are reused.

## Required endpoints

| Endpoint | Permission | Behavior |
|---|---|---|
| GET /api/v1/me/settings | admin/scouter | Full caller-owned settings record |
| PATCH /api/v1/me/settings | admin/scouter | `{baseRev, patch}`, full updated record |
| PUT /api/v1/team-settings | admin | `{baseRev, record: {teamNumber}}`, full updated record |

Writes require `Idempotency-Key`; all three endpoints require the usual bearer
session and supported client version. Guests get 403. There is no endpoint to read
or write another user's complete preferences, and no extra team-settings GET
endpoint: team settings arrive through the required global sync scope.

User settings are created on first access, including private sync bootstrap.
A stale `baseRev` returns 409 `rev_conflict` with the complete persisted `current`
record, including `id, userId, rev, updatedAt` and every stored key. An unwritten
document is initialized at revision 1, never represented by an incomplete rev-0
placeholder. Clients starting at baseRev 0 should merge their queued keys into the
returned current record and retry with a new operation key. Initialization before
a rejected patch has no opId, so it cannot acknowledge an unapplied client edit.

User patches merge top-level keys. Unmentioned keys are preserved; null removes a
key. Supplied nested objects/arrays replace that top-level value as an opaque unit,
matching the frontend's top-level patch shape. Unknown keys and opaque
`homeLayout` widget config/color data are retained unchanged, not reconstructed
from a whitelist. Known preference fields are validated against the frontend wire
types; unknown appBackground strings are allowed within its 80-character bound.
Validation does not inject defaults into or strip unknown fields from submitted
JSON. Record metadata cannot be patched. Nonfinite numbers are rejected and the
resulting document is limited to 128 KiB.

Successful settings writes increment revision once, even if the submitted values
equal the current values. An idempotent replay returns the original response
without applying the patch or publishing its changes again. A saved conflict
response also replays as originally returned; retry a resolved conflict under a
new operation key.

Team numbers are null (unset) or integers from 1 to 99999. This is one deployment-
wide setting, not a per-user number and not an immutable field: an admin can correct
it using the current revision. Login, refresh, and /me now return the shared
number in their auth user payloads.

## Sync and privacy

Supported sync entities now include:
- Global: `event, team, user, teamSettings`.
- User: `userSettings`, always resolved from the authenticated user's ID.
- Event: `eventTeam, match, eventSettings` (see `EVENT_SETTINGS.md`).

The wire scope is exactly `user`; `user:<someone-else>` is not accepted. Internally,
change records and snapshots are filtered by `user:<authenticated ID>`, and cursors
remain bound to that user and scope. Other accounts cannot consume those cursors
or read private preferences.

The global user directory includes `id, username, displayName, role, active, rev,
updatedAt`. It excludes guests, password hashes, auth versions, passphrases, and
scouter-level/other private preferences. Existing non-guest accounts are included
in bootstrap without a special backfill API.

Account creation, admin role/active changes, session revocation, and operator
account/reset commands now append directory updates transactionally. Admin
scouter-level edits append to the **target user's** private settings scope. Their
admin-facing user revision also advances, but the directory envelope never
contains the preference value. Own scouter-level changes keep that same projection
consistent. Other preference changes do not modify directory records.

Creation logs only the public directory projection and initial private settings,
never its passphrase. Client write envelopes include actorId and the operation's
Idempotency-Key as opId. MQTT publication and push-subscription cleanup are still
pending; these changes currently flow through HTTP sync only.

## Transactions and lock order

The shared idempotency transaction encloses mutation, revision updates, response
replay storage, and change-log append. A failure rolls everything back. Settings
initialization runs before the operation savepoint so a first-access conflict can
return a real persisted document; subsequent mutation still rolls back on error.

All account/settings writers acquire the change clock **before** locking user or
settings rows. Admin writers acquire their account-management advisory lock before
the clock. API writes first acquire their idempotency lock. This order also applies
to operator account/reset helpers and avoids inversion with snapshot creation.
The ordinary login/refresh path never requests the clock.

Live account/session permissions are checked again inside write transactions,
before serving stored responses. Concurrent patches to one revision serialize:
one succeeds and the other receives a complete conflict record. Missing-document
initialization also serializes, preventing duplicate settings rows.

## Remaining work

Event settings are covered separately in `EVENT_SETTINGS.md`, and the first TBA
operator import in `IMPORTS.md`. Scheduled imports, other providers,
scouting/collaboration entities, guest login/reads, and MQTT/push remain pending.
Self-service password changes remain deferred. The PWA's complete event bootstrap still requests unsupported entities,
so this is not yet production-ready sync.
