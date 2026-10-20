# Admin account API

Migration `0005` adds user revisions, per-user JSON settings, and an encrypted
replay-body flag. All endpoints below require a live admin bearer session. Writes
require a UUID `Idempotency-Key`; there is no public registration.

| Endpoint | Request | Response |
|---|---|---|
| GET /api/v1/admin/users | — | `{items: User[]}`, sorted by username; guests excluded |
| POST /api/v1/admin/users | `{username, displayName, role?: "admin" \| "scouter"}` | 201 `{user, passphrase}` |
| PATCH /api/v1/admin/users/{id} | Nonempty subset of `{role, active, scouterLevel}` | 200 updated User |
| POST /api/v1/admin/users/{id}/revoke-sessions | No body required | 204 |

User responses contain `id, username, displayName, role, active, rev, updatedAt,
scouterLevel`; never password hashes or authentication versions. Responses match
the existing frontend admin adapter. Listing is unpaginated for the single-team
deployment; this is not the public sync user directory.

Usernames are trimmed, lowercased, and restricted to ASCII letters, digits, dots,
underscores, and hyphens, starting with a letter or digit. Display names are
trimmed and must be nonempty. Both have a 128-character maximum. Account creation
only accepts admin/scouter roles. Patch rejects explicit nulls, unknown fields,
invalid roles/levels, and nonboolean active values. Duplicate usernames return
409 `username_taken`; missing or guest targets return 404 `not_found`.

## Passphrase delivery and replay

The server generates three independent words from EFF's 7,776-word large list and
two decimal digits using Python's `secrets`, e.g. `word-word-word-42`. This has
about 45.4 bits of entropy, above the contract's approximate 40-bit target. The
word list and attribution are bundled with the backend; generation needs no
network access. Accounts store only an Argon2id hash.

Only the creation response contains the initial passphrase; listing and patching
never return it. Retrying the same creation operation must recover the same
response, not lose the password after a dropped response. Therefore “once” means
one creation operation, including its seven-day idempotent replays. The complete
creation response is encrypted at rest with the deployment's existing Fernet
`refresh.key`. It is decrypted only after checking the requesting account's live
admin/session permissions inside the replay transaction. The signing key remains
separate; no cookie or access token is cached here.

Keep `refresh.key` stable and backed up for the seven-day retention window.
Missing/wrong replay encryption returns 503, never re-executes creation. Apply the
replay cleanup schedule in `IDEMPOTENCY.md`; otherwise expired ciphertext can
remain on disk even though it is no longer replayable. Database backups also
retain ciphertext. Replays preserve the original response even if the newly
created user's password or role has subsequently changed.

## Concurrency, settings, and revocation

Admin writes take a database-wide account-management advisory lock, then the
change-clock lock, then lock and recheck the acting user and session before replay
or mutation. This serializes the
small team's administrative operations and prevents concurrent demotions or
deactivations from removing the final active admin. That attempt returns
409 `last_admin` with the current account. There is no force override.

`scouterLevel` is stored in the target user's `user_settings.data`, not as a
separate user column. Patches merge it without deleting unknown settings keys.
Settings have their own revision and timestamp; the admin-facing user revision
also advances when its projected scouter level changes. Existing CLI-created
accounts get a settings row on first settings access or private bootstrap; newly
created CLI accounts now receive one immediately. Until initialization the admin
projection defaults to `new`. No-op patches do not advance revisions.

Session revocation increments the account authentication version and marks every
refresh family revoked in the same transaction. HTTP access and refresh tokens
stop working immediately; replaying the revocation does not increment twice.
Role changes and deactivation also revoke all sessions to avoid stale privileges.
Reactivation never revives old sessions. These actions require affected users to
sign in again. An admin who demotes, disables, or revokes their own session cannot
use that session to replay the action; authorization takes priority over replay.

## Still pending

Directory and user-settings change-log integration is implemented, including
private target-user scouter-level updates (see `SETTINGS.md`). Remaining work:
MQTT roleChanged/sessionRevoked fan-out,
broker revocation, push-subscription deletion, self-service password changes
(deferred by the owner; use operator resets), and
admin audit history are not implemented. There are no broker connections or push
rows to revoke yet. Do not connect the production PWA until these integrations and
the core sync API exist.

Tests cover passphrase hashing/encryption/replay, field validation, duplicate
usernames, guest exclusion, authorization before replay, opaque settings
preservation, per-device session invalidation, and concurrent last-admin protection.
Downgrading `0005` removes settings/revisions and discards encrypted replay rows
rather than exposing ciphertext through the old runner. Back up before downgrade;
an initial passphrase lost that way requires the operator password-reset command.
