# backend/

The VScout v2 server uses FastAPI, synchronous SQLAlchemy 2, Alembic, and PostgreSQL.

## Foundation (review slice 1)

Implemented: application factory, CORS/compression, request IDs, health endpoints,
user schema, and initial migration. Subsequent slices add account tooling and basic
authentication (see `AUTH.md`). The application API is partially implemented; this
is not a production-ready backend. Later sections describe completed slices.

From `backend/`, with PostgreSQL running:

```sh
cp .env.example .env
# Set DATABASE_URL to your PostgreSQL connection URL.
uv sync --locked
uv run alembic upgrade head
uv run uvicorn app.main:create_app --factory --reload
```

`GET /health/live` checks the process. `GET /health/ready` checks connectivity and
that the users table exists. Neither endpoint authenticates requests.

```sh
uv run pytest tests/test_app.py
uv run ruff check .
uv run ruff format --check .
uv run alembic check
```

To change the schema, edit the models, run
`uv run alembic revision --autogenerate -m "description"`, review the generated
migration, then run `uv run alembic upgrade head`. Run migrations once per deploy,
not in each API process. Never use ORM `create_all()` for production migrations.

Usernames will be normalized to lowercase by account creation/login code. Passwords
are stored as Argon2id hashes. `auth_version` is reserved for session invalidation
on password resets; HTTP authentication checks it on every request.

Deployment decisions: single team, one VPS, local Postgres and media, Compose and
Caddy. DigitalOcean backups are the chosen initial recovery mechanism, subject to
a restore test; they do not provide Postgres point-in-time recovery. This is an
explicit departure from the daily database-backup recommendation in the contract.

## Account tooling (review slice 2)

After applying migrations:

```sh
uv run vscout create-admin alex --display-name Alex
uv run vscout reset-password alex
```

Passwords are entered through a hidden, confirmed prompt, never CLI arguments.
These are operator-only commands requiring database access; there is no public
registration or email recovery. Resetting a password increments `auth_version`;
HTTP authentication rejects sessions created with an older version.

Run PostgreSQL integration tests against a dedicated disposable database (the tests
apply migrations; do not point them at production):

```sh
TEST_DATABASE_URL=postgresql+psycopg://user:password@localhost/vscout_test uv run pytest
```

## Reference data

Migration `0006` adds the required event, team, event-team, and match storage.
Migration `0007` adds transactional change-log storage and internal reference
upsert/delete services, including unchanged-import no-ops. The unrequested browse
endpoints have been removed. See [`REFERENCE.md`](REFERENCE.md) for the implemented
boundary. Migration `0008` adds the specified `/sync/changes` endpoint for these
reference entities with persisted bootstrap snapshots and opaque cursors; see
[`SYNC.md`](SYNC.md). Migration `0009` adds global team settings, and sync now also
includes the user directory and private user settings. Required settings endpoints
and admin change-log integration are covered in [`SETTINGS.md`](SETTINGS.md).
Reference tables start empty. The operator `vscout import-tba <eventKey> --game-id
<gameId>` command now imports TBA reference data; see [`IMPORTS.md`](IMPORTS.md)
for credentials, atomicity, caching, and limits. Scheduled jobs, Statbotics/Nexus,
MQTT import alerts/bulk resync, and scouting entities remain pending.
Schedule `vscout prune-sync` hourly for expired snapshots.

## Event settings

Migration `0010` adds the required admin `PUT /api/v1/events/{eventKey}/settings`
and event-scoped `eventSettings` sync. Event creation initializes defaults;
reference re-imports preserve them. Guest codes are validated and unique among
enabled events, with transactional revocation of bound guest session families.
Guest login/reads and MQTT/push side effects remain unavailable. See
[`EVENT_SETTINGS.md`](EVENT_SETTINGS.md) for details and remaining validation limits.

## Metadata and client compatibility

Public `/api/v1/meta` reports the compatibility floor and only implemented
capabilities. Other API calls outside `/auth/*` require `X-Client-Version`.
Configure `MIN_CLIENT_VERSION` (default `2.0.0-alpha.0`); see [`META.md`](META.md)
for SemVer rules, exemptions, and error responses. Self-service password changes
are deferred; operator password resets remain available.

## Admin HTTP accounts

Migration `0005` adds admin account listing/creation/patch/session-revocation APIs,
last-admin protection, JSON user settings, and encrypted passphrase replay. See
[`ACCOUNTS.md`](ACCOUNTS.md) for schemas, security behavior, and pending MQTT
integration.

## Durable write replay

Migration `0004` adds seven-day per-user Idempotency-Key response storage. Logout
is the first integrated endpoint and now requires the key. The shared runner,
transaction rules, cleanup command, and remaining login/refresh boundary are in
[`IDEMPOTENCY.md`](IDEMPOTENCY.md).

**Start with [`REQUIREMENTS.md`](REQUIREMENTS.md).** It lists what the server must do so the
VScout PWA (in `../app`) works offline, syncs correctly, and gets real-time updates and push
notifications. It sets behavior, not implementation.
