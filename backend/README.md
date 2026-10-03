# backend/

The VScout v2 server uses FastAPI, synchronous SQLAlchemy 2, Alembic, and PostgreSQL.

## Foundation (review slice 1)

Implemented: application factory, CORS/compression, request IDs, health endpoints,
user schema, and initial migration. Subsequent slices add account tooling and basic
authentication (see `AUTH.md`). The application API is not implemented yet; this is
not a production-ready backend.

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

**Start with [`REQUIREMENTS.md`](REQUIREMENTS.md).** It lists what the server must do so the
VScout PWA (in `../app`) works offline, syncs correctly, and gets real-time updates and push
notifications. It sets behavior, not implementation.
