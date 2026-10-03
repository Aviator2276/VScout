# Authentication implementation

## Token primitives (review slice 4)

RS256 access tokens last 15 minutes and include the user, device-bound MQTT client
ID, session ID, and account authentication version. HTTP authentication must check
the live account and session, not rely solely on JWT claims. The forthcoming MQTT
broker must independently enforce ACLs and token expiry; signing a JWT alone does
not implement topic authorization.

Refresh tokens are random bearer secrets. Only their SHA-256 digests are used for
lookup. During the contract's 60-second rotation grace period, an encrypted copy
of the successor token permits replaying the same cookie after a lost response.
The encryption key is separate from the signing key and is never stored in SQL.
Expired replay material must be pruned by the auth cleanup command.

Generate deployment keys once, from `backend/`:

```sh
uv run vscout init-auth-keys secrets/auth
```

The command refuses to overwrite an existing directory. Keep both generated files
private and included in your recovery plan. Set `AUTH_KEY_DIR=./secrets/auth` when
running on the host. For containers, mount the directory read-only at `/run/auth`,
set `AUTH_KEY_DIR=/run/auth`, and grant UID 10001 read access. Never regenerate keys
on each deploy. Key rotation and multiple simultaneous signing keys are not yet
implemented.

## HTTP endpoints (review slice 5)

Implemented:

- `POST /api/v1/auth/login`: username/password and device metadata.
- `POST /api/v1/auth/refresh`: 30-day sliding sessions; 60-second old-token replay.
- `POST /api/v1/auth/logout`: revoke the authenticated device session.
- `GET /api/v1/me`: live account and session validation.
- `GET /.well-known/jwks.json`: public signing key only.

Set `AUTH_KEY_DIR` to enable authentication. With it unset, auth requests return
503 while foundation health endpoints remain available. An invalid configured key
path fails startup rather than silently generating replacement keys.

Cookies are always Secure, HttpOnly, SameSite=Strict, and scoped to `/api/v1/auth`.
Use HTTPS for browser testing; do not disable Secure in production. The frontend
must use `credentials: 'include'` for cross-origin login/refresh and bearer JWTs
for normal API calls. Origin checks reject cookie-auth requests from origins other
than `PWA_ORIGIN`; non-browser clients without Origin remain supported.

Login limits persist in Postgres: 10 attempts per username and 300 per source IP
per 10-minute window, including successful attempts. The IP limit accommodates
venue NAT. Username limits can temporarily prevent legitimate login after an
attacker's attempts; tune thresholds with actual venue traffic.

`TRUST_CADDY_CLIENT_IP` defaults to false. Only enable it when the API is reachable
exclusively through a proxy that overwrites `X-VScout-Client-IP`. Do not trust
arbitrary client-supplied forwarding headers. A later deployment overlay configures
this explicitly for the private Compose network.

Run `uv run vscout prune-auth` periodically (for example every minute via a systemd
timer) to erase expired refresh replay ciphertext and rate-limit buckets and remove
expired session families. Delayed cleanup does not extend token validity.

## Remaining contract work

This is not yet the complete auth contract: durable seven-day Idempotency-Key
response replay, guest/event access, admin HTTP endpoints, self-service password
changes, `/meta` and client-version gating, push-subscription cleanup, and MQTT
session/ACL integration remain. Do not advertise these capabilities or connect the
production PWA yet. Account resets invalidate HTTP access immediately; future MQTT
connections must enforce expiry/revocation independently. Team number is returned
as null until team settings exist.

The PostgreSQL integration tests cover secure cookies, private-key exclusion from
JWKS, concurrent refresh replay, expired grace, per-device logout, account disable,
password-reset invalidation, origin checks, sanitized errors, and login throttling.
