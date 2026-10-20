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
- `POST /api/v1/auth/logout`: revoke the authenticated device session; requires a
  UUID `Idempotency-Key` and supports durable seven-day replay (see `IDEMPOTENCY.md`).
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

## Site-wide HTTP rate limiting

The custom Caddy build enforces one sliding-window limit across all HTTP paths,
including login and preflight requests. The default is 3,000 requests per minute
per source IPv4 address or IPv6 /64, configurable with `HTTP_RATE_LIMIT_EVENTS`
and `HTTP_RATE_LIMIT_WINDOW`. This initial allowance budgets about 30 requests
per device per minute for 100 devices sharing a venue IP; measure reconnect bursts
and tune before competition. An abusive client can exhaust its shared venue bucket.

This implements the owner's simplification in place of username/device-specific
login and guest-code counters. It is broad traffic protection, not strong
credential brute-force protection. No endpoint-specific login counters remain.
The API must stay private behind Caddy: direct Uvicorn development is unthrottled.
The key uses the connection address, never client-supplied forwarding headers.
Do not put another proxy in front without revisiting trusted IP handling.

Caddy returns RFC 9457 JSON with `code: rate_limited`, a request ID, and
`Retry-After`. Error responses include credentialed CORS only for `PWA_ORIGIN`.
A rejected preflight appears as a browser network error rather than readable JSON.
Limiter state is in memory and resets on process restart, not config reload.
HTTP limiting does not throttle messages inside an already-open MQTT WebSocket.

Run `uv run vscout prune-auth` periodically (for example every minute via a systemd
timer) to erase expired refresh replay ciphertext and remove expired session
families. Delayed cleanup does not extend token validity.

## Admin accounts

Admin listing, creation, role/active/scouter-level updates, and session revocation
are implemented over HTTP. See `ACCOUNTS.md` for request/response shapes, last-admin
protection, and encrypted initial-passphrase replay. Role changes and deactivation
revoke all HTTP sessions; users must sign in again. MQTT and push cleanup remain
pending.

## Metadata and version checks

Public `/api/v1/meta` and client-version enforcement are implemented; see `META.md`.
Auth endpoints are exempt from the version gate. Other API calls require a valid
`X-Client-Version` header, including `/me` and admin endpoints.

## Remaining contract work

This is not yet the complete auth contract: seven-day credential-response replay
for login/refresh, guest/event access, self-service password
changes (deferred by the owner), push-subscription cleanup, and MQTT
session/ACL integration remain. Do not advertise these capabilities or connect the
production PWA yet. Account resets invalidate HTTP access immediately; future MQTT
connections must enforce expiry/revocation independently. Login, refresh, and /me
return the global team number, or null while unset; see `SETTINGS.md`.

The PostgreSQL integration tests cover secure cookies, private-key exclusion from
JWKS, concurrent refresh replay, expired grace, per-device logout, account disable,
password-reset invalidation, origin checks, sanitized errors, and absence of account
lockout counters. Docker proxy tests cover the site-wide limit, spoofed forwarding
headers, CORS, error shape, Retry-After, and recovery after the window expires.
