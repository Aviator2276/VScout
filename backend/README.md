# VScout backend (Node 22 + Fastify + SQLite)

The server behind the VScout PWA in `../app`: accounts, offline sync (change log + cursors),
writes with idempotency and optimistic concurrency, MQTT fan-out and RPC, SSE, Web Push, photo
uploads, and imports from The Blue Alliance, Statbotics and FRC Nexus.

- **What it must do:** [`REQUIREMENTS.md`](REQUIREMENTS.md) (§16 production notes, §17 multiple teams, §18 self-hosting).
- **Stack:** Node 22 (`node:sqlite`), Fastify 5, zod, jose, sharp, mqtt, web-push.

## Develop

```sh
nvm use               # Node 22
npm ci
cp .env.example .env  # optional; TBA_API_KEY to import real events
npm run dev           # http://localhost:8080/api/v1 (prints the first admin's passphrase)
npm test              # vitest: unit + integration
npm run typecheck
```

Point the app at it with `VITE_API_URL=http://localhost:8080/api/v1`.

## Deploy (one VPS)

```sh
cd deploy
cp .env.example .env          # fill in domains, keys (see comments), EMQX dashboard password
docker compose up -d --build  # api + EMQX + Caddy (TLS) + daily backups
docker compose exec api cat /data/initial-admin-passphrase.txt   # then delete it
```

- API: `https://API_DOMAIN/api/v1`, MQTT: `wss://API_DOMAIN/mqtt`, health: `/api/v1/healthz`.
- Backups land in `BACKUP_DIR` daily; copy them off the server. Restore = stop `api`, replace
  `/data/vscout.db` with a backup file (remove `vscout.db-wal`/`-shm`), start `api`.
- Locked out: `docker compose exec api npm run create-admin -- <username>`.
- Without Docker: `npm ci && npm run build && NODE_ENV=production npm start` behind any TLS proxy
  (set `TRUST_PROXY=1`), with EMQX configured like `deploy/emqx/base.hocon`.

## Layout

| Path | What |
|---|---|
| `src/server.ts` | entry: config → services → HTTP → MQTT → jobs; shutdown |
| `src/app.ts`, `src/routes/` | Fastify app and endpoints |
| `src/domain/` | store, change log, sync, writes, routing (who sees what), settings |
| `src/auth/` | tokens (RS256 + JWKS), sessions, guards, MQTT ACLs |
| `src/realtime/` | MQTT link, RPC over MQTT 5, SSE, publisher |
| `src/imports/` | TBA / Statbotics / Nexus importers with an HTTP cache |
| `src/push/` | Web Push delivery and match reminders |
| `src/jobs/` | scheduler, pruning |
| `src/cli/` | `create-admin`, `backup` |
| `deploy/` | Docker Compose, Caddy, EMQX config, `.env.example` |
