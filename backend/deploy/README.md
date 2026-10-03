# Single-VPS deployment (review slice 3)

The base stack serves the backend foundation. The optional auth overlay below
adds signing keys and trusted proxy handling. Frontend static hosting, the MQTT
broker, and background workers will be added with their respective features.
Do not point the production PWA at this incomplete API yet.

## First start

Install Docker Engine with Compose on the VPS. From `backend/`:

```sh
cp deploy/compose.env.example .env
# Edit .env: use a strong password in BOTH password fields, and your real domains.
docker compose up --build -d
```

Use an alphanumeric generated database password in the example URL, or URL-encode
special characters. Postgres initializes credentials only on an empty data volume;
editing `.env` later does not change an existing database's password.

Point the API domain's DNS at the VPS. Open TCP 80/443, restrict SSH, and keep
Postgres unexposed. Caddy obtains TLS certificates automatically. For local HTTP
smoke tests, use `API_ADDRESS=http://localhost` (not for production cookies).
Use DNS-only records initially if managing the domain through Cloudflare.

The database health check gates the migration service; successful migrations gate
the API; its readiness check gates Caddy. The API is a non-root container. TLS is
terminated at Caddy. General forwarded headers are not trusted. Caddy overwrites
`X-VScout-Client-IP` with the connection address; only the auth overlay enables
trust in that header, and the API must stay unexposed on the private Docker network.
If adding another proxy (including Cloudflare proxying), configure trusted upstream
IP handling before enabling it; otherwise rate limiting groups requests by proxy IP.

```sh
docker compose exec api vscout create-admin alex --display-name Alex
docker compose exec api vscout reset-password alex
docker compose ps
docker compose logs --tail=100 api migrate caddy
```

## Enable the auth slice

After building the image, create keys once (from `backend/`):

```sh
mkdir -p secrets
docker compose run --rm --no-deps --user 0 \
  -v "$PWD/secrets:/secrets" api sh -c \
  'vscout init-auth-keys /secrets/auth && chown -R 10001:10001 /secrets/auth'
docker compose -f compose.yaml -f compose.auth.yaml up -d
```

The overlay requires an existing key directory and mounts it read-only. It enables
RS256 auth and trusts only the custom header overwritten by Caddy. Include
`-f compose.yaml -f compose.auth.yaml` on later deployment commands so recreated
API containers retain their auth configuration. HTTPS is required for cookies.

Schedule this command every minute on the host, with the working directory set to
`backend/`, to prune expired auth state:

```sh
docker compose -f compose.yaml -f compose.auth.yaml exec -T api vscout prune-auth
```

See `../AUTH.md` for implemented endpoints and remaining contract work. In
particular, guest/event access and seven-day response replay are not implemented.

## Updating

Deploy outside competition hours. This is not zero-downtime deployment.

```sh
docker compose build
docker compose run --rm migrate
docker compose up -d --force-recreate api
```

Review migrations before running them. Application rollback does not automatically
undo database migrations; use backward-compatible schema changes where possible.

## Persistence and recovery

Named volumes hold Postgres data, media, and Caddy certificates/configuration on the
Droplet's disk. Never run `docker compose down -v` unless deliberately deleting all
of that data. Avoid changing Compose's project name between deploys, because it
changes which named volumes Compose uses.

DigitalOcean backups are the owner's chosen initial recovery mechanism. Before
production, restore a backup to a separate Droplet and verify PostgreSQL startup,
users, and uploaded files. Do not assume attached volumes are covered by Droplet
backups. There is no point-in-time database recovery in this setup. Monitor disk
space and available backup retention.

## Local development

To run only Postgres in Docker and the API on the host, copy `../.env.example` to
`../.env` and run these commands from `backend/`:

```sh
docker compose -f compose.yaml -f compose.dev.yaml up -d db
uv run alembic upgrade head
uv run uvicorn app.main:create_app --factory --reload
```

The development override publishes Postgres to loopback only. Do not use the
override on the VPS. Host development uses `localhost` in `DATABASE_URL`; the full
Compose stack uses `db`.
