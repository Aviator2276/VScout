# Durable write replay

## Implemented scope

`app/idempotency.py` provides a shared PostgreSQL transaction runner. The first
HTTP integration is `POST /api/v1/auth/logout`, which now requires a UUID
`Idempotency-Key`. Admin account writes also use this runner (see `ACCOUNTS.md`).
Future application writes must use it too.
It is not generic response-caching middleware: middleware cannot atomically commit
an endpoint's independent database transaction and its replay record.

Login and refresh are deliberately not integrated in this slice. Login verifies
credentials each time; refresh retains its existing 60-second rotation replay.
Seven-day credential-response replay needs a separate security design, including
encrypted credentials, session expiry/revocation checks, and cookie handling.
This remains a gap against REQUIREMENTS.md's all-writes contract, not a claim of
complete auth idempotency. No token response or refresh cookie is stored here.
Admin creation passphrases are the narrowly scoped exception for credentials:
those complete response bodies are encrypted using the deployment Fernet key.

## Request and transaction rules

- Records are scoped by authenticated user ID and UUID key, not by device or
  transport. Never use a caller-supplied user ID without authenticating it.
- Authenticate and authorize before replay lookup. A revoked account/session must
  not retrieve cached responses. The runner's optional `authorize(db)` hook runs
  inside the transaction before replay lookup; admin writes use it to lock and
  revalidate account/session permissions. Logout alone accepts its already-revoked session
  so repeating a successful logout remains possible; account disable, password
  reset, token expiry, and device ownership are still checked.
- The fingerprint covers method, path, raw query, If-Match, Content-Type, and exact
  request body bytes. Retries must retain that representation: reformatting JSON
  also counts as changing the request. Authorization and Idempotency-Key are not
  hashed. A future MQTT adapter must reconstruct the same logical HTTP inputs;
  transport envelope IDs and transport-specific headers must not affect them.
- A nonblocking transaction-scoped PostgreSQL advisory lock serializes each
  `(userId, key)` across API processes. An overlapping retry returns
  `409 request_in_progress`, `current: null`, and `Retry-After: 1`. The lock uses a
  64-bit digest; a hash collision can cause a harmless temporary busy response.
- A completed matching request replays the stored status, exact body bytes, and
  representation headers. A different fingerprint returns
  `422 idempotency_key_reuse`. Request IDs on current HTTP headers can differ from
  an original error body's stored request ID.
- The callback receives the runner's SQLAlchemy session and must not commit,
  roll back, close it, or open a separate write transaction. Return a `WriteResult`
  with a 2xx status, or raise `Problem`. Domain mutations and replay storage commit
  together. A crash before commit leaves neither; after commit, a lost response
  is recovered by replay. External side effects require a transactional outbox,
  not direct network calls inside the callback.
- Terminal `Problem` responses (400, 404, 409, 413, 422) roll back callback changes
  through a savepoint and persist the error response. `request_in_progress`, auth
  failures, rate limits, 5xx errors, and unexpected exceptions roll back everything
  and can be retried. Validation/auth failures before the runner are not stored.
- Only Content-Type, ETag, and Location may be stored as response headers. Never
  put credentials in unencrypted response bodies. Passing `cipher` encrypts the
  stored body and marks the row as encrypted; replay requires a valid cipher or
  returns 503. Admin account creation uses this for initial passphrases. Logout regenerates
  the cookie-deletion header outside replay storage; it contains no bearer secret.

Retention is seven days from completion, without extension on replay. After
expiry, the key can execute again even if cleanup has not run. Entity IDs,
revisions, and business constraints must still guard against obsolete writes.
Deleting a user cascades their replay records.

## Operations

Apply migration `0004` before running this slice. Schedule this command hourly
alongside the existing auth cleanup (use the Compose auth overlay when deployed):

```sh
uv run vscout prune-idempotency
```

Late cleanup does not affect replay expiry. Monitor the table's disk usage; it
stores response bodies for every completed operation. There is no global request
body-size policy in this slice; add endpoint-specific payload bounds as application
writes and media endpoints are introduced.

PostgreSQL integration tests cover replay after connection disposal and later
entity changes, request mismatches, user isolation, concurrent retries, rollback
on failures, terminal-error replay, expiry, pruning, and rejection of secret
headers. HTTP tests cover key validation, logout cookie deletion, and live auth
checks on replay.
