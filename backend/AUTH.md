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

The session tables and cryptographic helpers do not expose any authentication
endpoints on their own; those follow in the next slice.
