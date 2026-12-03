# Docker images (linux/amd64)

VScout ships as two images, built for **linux/amd64 only**:

| Image | Built from | What it is |
|---|---|---|
| `ghcr.io/aviator2276/vscout-web` | `app/Dockerfile` | The PWA on nginx. It also proxies `/api/` to the API and `/mqtt` to the broker, so the app and API share one origin. |
| `ghcr.io/aviator2276/vscout-api` | `backend/Dockerfile` | The API (Node 22 + SQLite). It also runs the daily backup with a different command. |

The broker is the stock `emqx/emqx:5.8.6` image, configured by `backend/deploy/emqx/base.hocon`.

## Build plan

1. **On every pull request** into `dev` or `main` that touches `app/` or `backend/`,
   `.github/workflows/docker.yml` builds both images for `linux/amd64`. It doesn't push them; this
   only proves the Dockerfiles still build.
2. **On a push to `main`** the same workflow pushes `:latest`, `:main` and `:sha-<short>` to GHCR.
3. **On a `v*` tag** (e.g. `v2.0.0`) it pushes `:2.0.0`, `:2.0` and `:sha-<short>`. Pin a server to
   one of these tags to control when it updates.
4. Layers are cached in GitHub Actions per image, so a change to one side rebuilds only that image.
5. Locally, `docker buildx bake` builds both images (`docker-bake.hcl`):

   ```sh
   docker buildx bake                                      # vscout-web:local, vscout-api:local
   GIT_SHA=$(git rev-parse HEAD) TAG=test docker buildx bake --load
   REGISTRY=ghcr.io/aviator2276 TAG=2.0.0 docker buildx bake --push
   ```

   On an arm64 machine (Apple silicon), the build runs under emulation and is slower. The images
   are still amd64.

### What each build does

- **web:** `pnpm install --frozen-lockfile` and then `pnpm build` (the app, the service worker and
  `version.json`) run on the build machine's own architecture, because the output is plain static
  files. The files are then copied into `nginx:1.27-alpine` with `app/deploy/nginx.conf`, the same
  cache headers that `pnpm test:nginx` checks. The image adds
  `deploy/docker/proxy.conf.template`, which fills in these variables when the container starts:

  | Variable | Default | |
  |---|---|---|
  | `API_UPSTREAM` | `api:8080` | API container `host:port` |
  | `MQTT_UPSTREAM` | `emqx:8083` | Broker WebSocket listener |
  | `NGINX_RESOLVER` | `127.0.0.11` | Docker's built-in DNS. It works on user-defined networks (compose creates one). On the default `bridge` network, set a reachable DNS server or use IPs. |

  The upstream names are looked up per request, so nginx starts before the API and broker do.
  Until the API is up, `/api/` returns 502 and the app keeps working offline. Requests to the API
  carry `X-Forwarded-Host`, so team subdomains (`team2276.example.org`) reach the right team.

- **api:** `npm ci` and the TypeScript build run on amd64. `sharp`'s prebuilt binaries are for
  glibc on amd64, so this stage always runs on the target platform. The runtime is
  `node:22-bookworm-slim`. The container starts as root only to hand `/data` (and `/backups`, when
  mounted) to `PUID:PGID` (default `1000:1000`). It then drops privileges with `setpriv`, so a host
  folder mounted at `/data` works whoever owns it on the host.

### Building behind a TLS-inspecting proxy

Both Dockerfiles accept an optional extra CA as a build secret. A secret is never stored in the
image:

```sh
docker buildx build --platform linux/amd64 --secret id=ca,src=/path/to/ca.crt -t vscout-web app
```

## Running it

`docker/compose.yaml` runs the stack on one host: `web` (published on `VSCOUT_HTTP_PORT`, default
8080), `api`, `emqx` and `backup`.

```sh
cp docker/.env.example docker/.env      # fill it in; never commit it
docker compose -f docker/compose.yaml up -d
```

- TLS is terminated in front of `web` (a reverse proxy or a Cloudflare Tunnel). The API refuses to
  start in production with an `http://` `PUBLIC_API_URL` or insecure cookies.
- `TRUST_PROXY` counts every proxy in front of the API: `web`'s nginx, plus each proxy in front of
  it. The Traefik and Cloudflare examples are in `backend/REQUIREMENTS.md` §18.
- Data lives in `VSCOUT_DATA_DIR` (one SQLite file per team plus media). Backups go to
  `VSCOUT_BACKUP_DIR` once a day; copy them off the machine too.
- To update, run `docker compose pull && docker compose up -d`. The app shows its update prompt
  once the new `version.json` is live.

`backend/deploy/` is the other layout: a VPS with Caddy getting its own certificates, where the
API sits on its own domain. Both layouts use the same API image.

## Checked

Checked on 2026-12-03 on amd64:

- Both images build; their compressed sizes are about 22 MB (web) and 108 MB (api).
- The compose stack starts healthy with two teams. A sign-in through `web` works, and MQTT over
  `/mqtt` authenticates. The browser subscribes only under `vscout/t/2276/`.
- A host-mounted data folder ends up owned by uid 1000.
- `web` starts with no API running.
