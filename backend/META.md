# Metadata and client-version gate

`GET /api/v1/meta` is public and does not query PostgreSQL or require auth keys.
It returns `apiVersion: 1`, the configured `minClientVersion`, and a fresh
millisecond-precision UTC `serverTime`. Responses are `Cache-Control: no-store`.
The HTTP server supplies the standard Date header.

The backend currently returns `activeGameId: null`, `gameSchemaVersions: {}`,
and `capabilities: {}`. No game validation or optional feature is advertised
before it exists. Empty capabilities do not mean the core sync API is ready;
do not connect the production PWA yet.

## Configuration

Set `MIN_CLIENT_VERSION` in the backend environment. The default
`2.0.0-alpha.0` matches the current frontend development release. The same value
feeds both metadata and enforcement. Configuration must be a valid SemVer 2.0
string, at most 128 characters; invalid settings fail startup.

The minimum is an operator-controlled compatibility floor, not the server package
version and not automatically the newest frontend release. Raise it only when an
older client is actually incompatible. With Compose, edit `.env` and recreate
the API using the usual auth overlay. Changing the value requires an API restart.
MQTT status publication is still pending and must use this same setting when added.

## Enforcement

Every `/api/v1/*` request other than the exceptions below must carry exactly one
`X-Client-Version` header containing valid SemVer, at most 128 characters.

- Below the minimum: 426 `upgrade_required` with `minVersion`.
- Missing, duplicate, oversized, or malformed: 422 `validation_failed` with a
  field error at `header.X-Client-Version`.
- Equal or newer: continue with normal authentication, authorization, and routing.
- Prereleases follow SemVer precedence: `alpha.2 < alpha.10 < beta < rc < release`.
  Build metadata does not affect precedence. Leading `v`, abbreviated versions,
  whitespace, and leading-zero numeric identifiers are not accepted.

The gate runs before body parsing, endpoint execution, and idempotency lookup.
An old client cannot make a write or read a cached write response. Rejected
requests consume no idempotency key; after updating, the client can retry using
the original key. Version errors use the normal problem JSON, request IDs,
no-store headers, and configured-origin credentialed CORS.

Exceptions:
- `/api/v1/meta`, including the framework's trailing-slash redirect.
- The `/api/v1/auth/*` namespace, so login, refresh, and logout remain reachable.
- OPTIONS requests, including browser CORS preflights.
- Non-API operational paths such as health checks and JWKS.

Exempt requests still undergo their normal authentication and validation; an
exemption is not authorization. The gate also applies to unknown API paths.
The similarly named `/api/v1/metadata` and `/api/v1/authentic` are not exempt.

## Next backend work

Self-service password changes are deferred by the owner; the operator CLI remains
the password-reset path. The required reference schema and transactional
change-log write service now exist (see `REFERENCE.md`). Unrequested browse
endpoints have been removed. The specified `/sync/changes` now serves those four
reference entities plus the directory and user/team settings with bootstrap and
cursors (see `SYNC.md` and `SETTINGS.md`). Next are event settings, provider imports,
and scouting writes with their remaining scope permissions.
