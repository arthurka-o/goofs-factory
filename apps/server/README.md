# goofs-server

The managed Goofs Factory service: desktop account auth, subscription billing, the metered vendor
gateway, the curated library and the signed update feeds. It stores no goofs, state, prompts or
stream content; gateway payloads live in memory for the length of a call.

## Run

    cargo run -p goofs-server -- --help
    cargo run -p goofs-server -- --print-ready --create-database

Flags override the environment.

| Flag | Meaning |
| --- | --- |
| `--bind ADDR` | the listen address, default `127.0.0.1:8787` |
| `--database-url URL` | the Postgres URL, default `postgres://postgres@127.0.0.1:5432/goofs_factory` |
| `--public-url URL` | the public base URL of the service, default `http://127.0.0.1:<port>` |
| `--signing-key PATH` | the Ed25519 seed file that signs the library and update feeds |
| `--library-dir DIR` | a directory with `catalog.json` and the curated artifacts |
| `--kill-switch` | start with the managed gateway paused |
| `--create-database` | create the database of the URL when it is absent |
| `--test-mode` | fake vendors, the test control surface and the test fixtures |
| `--print-ready` | print the ready line on stdout |
| `--version`, `--help` | print the version or the usage |

Logs go to stderr. The ready line is `{"event":"ready","url":"...","port":0,"pid":0}`.

## Environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `DATABASE_URL` | `postgres://postgres@127.0.0.1:5432/goofs_factory` | the Postgres database of the service |
| `DATABASE_CREATE_IF_MISSING` | `false` | create the database when it is absent |
| `DB_POOL_SIZE` | `4` | the number of database connections |
| `DB_CONNECT_ATTEMPTS` | `30` | connection attempts before the server gives up |
| `DB_CONNECT_RETRY_MS` | `500` | the delay between two attempts |
| `BIND_ADDR` | `127.0.0.1:8787` | the listen address |
| `APP_PUBLIC_URL` | `http://127.0.0.1:<port>` | the base URL of the links the server hands out |
| `KILL_SWITCH` | `false` | start with the managed gateway paused |
| `ADMIN_TOKEN` | none | the bearer token that publishes update releases |
| `SIGNING_KEY_PATH` | none | the Ed25519 seed file of the feeds |
| `LIBRARY_DIR` | none | the curated library directory |
| `LIBRARY_RELEASE_ID` | none | the release id of the library index |
| `LLM_BASE_URL`, `LLM_API_KEY` | none | the LLM vendor endpoint and key |
| `TTS_BASE_URL`, `TTS_API_KEY` | none | the TTS vendor endpoint and key |
| `GATEWAY_LLM_MODELS`, `GATEWAY_TTS_MODELS` | none | the model allowlists, empty outside test mode |
| `LLM_PRICE_MICROCENTS_PER_UNIT` | `100` | the price of one LLM token in microcents |
| `TTS_PRICE_MICROCENTS_PER_UNIT` | `30000` | the price of one TTS character in microcents |
| `LLM_MODEL` | none | the server-side model of every managed completion; clients never choose it |
| `LLM_MAX_OUTPUT_TOKENS` | `4096` | the output token cap of a completion |
| `LLM_REASONING_EFFORT` | `default` | sent as `reasoning_effort`: `default`, `none`, `low`, `medium`, `high`, `xhigh` or `max` |
| `GATEWAY_MAX_REQUEST_BYTES` | `262144` | the request size cap of a gateway call |
| `GATEWAY_UPSTREAM_TIMEOUT_MS` | `60000` | the timeout of a vendor call |
| `GATEWAY_FAKE_UPSTREAM` | test mode | answer gateway calls with the built-in fake |
| `GATEWAY_FAKE_DELAY_MS` | `1500` | the delay of the slow fake models |
| `SPEND_LIMIT_CENTS` | `1000` | the spend cap of an account per period |
| `CONCURRENCY_LIMIT` | `4` | the concurrent gateway calls of an account |
| `REQUEST_LIMIT_PER_MINUTE` | `60` | the gateway calls of an account per minute |
| `RESERVATION_TTL_SECONDS` | `600` | the lifetime of an unsettled reservation |
| `SESSION_TTL_SECONDS` | `3600` | the lifetime of a session token |
| `REFRESH_TTL_SECONDS` | `2592000` | the lifetime of a refresh token |
| `AUTH_CODE_TTL_SECONDS` | `300` | the lifetime of an authorization code |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | none | the Stripe key and the webhook signing secret |
| `STRIPE_BASE_URL` | `https://api.stripe.com` | the Stripe API endpoint |
| `STRIPE_PRICE_PRO` | none | the Stripe price id of the pro plan |
| `STRIPE_ALLOW_LIVE` | `false` | accept live Stripe keys and live-mode events |
| `STRIPE_WEBHOOK_TOLERANCE_SECONDS` | `300` | the age a webhook signature may have |
| `TEST_MODE` | `false` | the same as `--test-mode` |
| `TEST_CONTROL_KEY` | none | the `x-test-key` of the test control surface |
| `TEST_ACCOUNT_EMAIL` | `test@goofs.local` | the account of test mode |
| `LOG_FORMAT` | text | `json` selects JSON logs on stderr |

## Database

`DATABASE_URL` is a `postgres://` URL with the host, port, database and optional user:

    postgres://postgres@127.0.0.1:5432/goofs_factory
    postgres://goofs:secret@db.internal:5432/goofs_factory?sslmode=disable

The server creates its schema on the first start and never migrates it: the tables
`accounts`, `auth_codes`, `sessions`, `refresh_tokens`, `usage_ledger`, `usage_accounts`,
`library_artifacts`, `update_releases` and `stripe_events` are created when they are absent.
`usage_ledger` and `update_releases` are append-only, and the ledger keeps its rows for 400 days.

## Signing key

The feeds are signed with Ed25519. The key file holds the 32-byte seed as 64 hex characters,
optionally followed by the public key, so 128 hex characters:

    printf '%s' '2f8a...' > signing-key.hex
    goofs-server --signing-key signing-key.hex

A file that starts with `ed25519:` is read as hex after that prefix. The seed is the private
half: keep it out of the repository and out of the build jobs. The matching public key is
committed under `packaging/keys/` and staged into desktop resources. The server prints the public key
hex on startup. The signature of a feed covers the canonical JSON of the payload: object keys
sorted, no whitespace. A library artifact is signed over its bytes, an update manifest over the
manifest object without its `signature` field.

## Routes

Every `/v1` route answers JSON. Errors carry the protocol envelope
`{ tag, message, fieldPath?, expected?, retryable, logRef?, requestId? }`; the gateway routes
carry the gateway envelope `{ tag, message, retryable, charged, logRef? }`.

| Route | Purpose |
| --- | --- |
| `GET /healthz` | the version, the database state and the kill switch |
| `GET /v1/auth/authorize` | the URL the desktop opens in the system browser |
| `GET /auth/authorize` | the sign-in page of the browser step |
| `POST /auth/authorize` | the sign-in form of the browser step |
| `POST /v1/auth/token` | exchange an authorization code for a session |
| `POST /v1/auth/refresh` | rotate a refresh token into a new session |
| `POST /v1/auth/revoke` | revoke one session of the account |
| `POST /v1/auth/logout` | revoke the session of the bearer token |
| `GET /v1/auth/session` | the account behind the bearer token |
| `GET /v1/account` | the account behind the bearer token |
| `GET /v1/sessions` | the live sessions of the account |
| `POST /v1/gateway` | a managed vendor call |
| `POST /v1/gateway/llm/complete` | a managed completion |
| `POST /v1/gateway/tts/speak` | managed speech |
| `POST /v1/gateway/cancel` | abort an in-flight call of the account |
| `POST /v1/usage/reserve` | reserve the worst case usage of a call |
| `POST /v1/usage/settle` | settle a reservation against the vendor usage |
| `POST /v1/usage/refund` | refund the difference of a reservation |
| `GET /v1/quota` | the spend and rate caps of the account |
| `GET /v1/gateway/usage` | the ledger entries of the account |
| `GET /v1/library` | the curated library index |
| `GET /v1/library/artifact/{id}` | the bytes of one signed artifact |
| `POST /v1/updates/check` | the newest signed manifest of a channel |
| `GET /v1/updates/{channel}/manifest` | the newest manifest, 204 when the client is current |
| `POST /v1/updates/{channel}/releases` | publish a release, needs `ADMIN_TOKEN` |
| `POST /v1/billing/checkout` | start a Stripe checkout session |
| `POST /v1/billing/portal` | start a Stripe billing portal session |
| `GET /v1/billing/subscription` | the subscription state of the account |
| `POST /v1/billing/webhook` | receive a Stripe event, verified by HMAC |

The gateway, usage, quota, billing and account routes need `Authorization: Bearer <session token>`.

The aliases `/auth/token`, `/v1/me`, `/v1/sessions`, `/v1/gateway/quota`, `/v1/gateway/usage`,
`/v1/library/index` and `/webhooks/stripe` answer the same as their contract route.

## Auth flow

1. The desktop sends `GET /v1/auth/authorize?redirectUri=...&codeChallenge=...&codeChallengeMethod=S256&state=...`
   and gets the `authorizationUrl` to open in the system browser, plus the `state` to check.
2. The browser signs in on `GET /auth/authorize`; the server redirects to `redirectUri` with the
   `code` and the `state`.
3. The desktop sends `POST /v1/auth/token` with the `code`, its `codeVerifier` and the
   `redirectUri`, and gets a session token and a refresh token. The code is single use.
4. `POST /v1/auth/refresh` rotates the refresh token and the session token. A refresh token that
   is presented twice revokes the whole session.

The redirect target must be an `http` loopback URL. The client id `goofs-desktop` is the only
allowed public client and it holds no secret.

## Managed gateway

The gateway accepts the operations `llm.complete` and `tts.speak` with the models of the
allowlist. A call reserves the worst case in the ledger, calls the vendor, settles the vendor
usage and refunds the difference. The same idempotency key answers with the same result while the
result is cached in memory, and a key that was already charged is refused with a conflict. The
per-account caps are the spend limit, the concurrency limit, the requests per minute and the
request size; `KILL_SWITCH` pauses every call at once. Failed, cancelled and timed-out calls settle
at zero units and report `charged: false`. The ledger keeps the operation, the model, the units
and the amounts, never the prompt or the text.

## Test mode

`--test-mode` mounts the control surface and the fake vendors. The mode refuses a bind address
that is not a loopback address.

| Route | Purpose |
| --- | --- |
| `POST /test/kill-switch` | turn the kill switch on or off |
| `POST /test/usage/caps` | set the caps of an account |
| `POST /test/updates/{channel}/releases` | publish a test release |
| `POST /test/upstream/llm/v1/chat/completions` | the fake LLM vendor |
| `POST /test/upstream/tts/v1/tts/speak` | the fake TTS vendor |
| `GET /test/upstream/tts/audio/{id}` | the audio of a fake speech call |
| `GET /test/update/{releaseId}/{name}` | the bytes of a test update artifact |
| `POST /test/stripe/v1/checkout/sessions` | the fake Stripe checkout |
| `POST /test/stripe/v1/billing_portal/sessions` | the fake Stripe portal |
| `GET /test/stripe/page/{kind}/{id}` | the page of a fake billing session |

The control routes need the `x-test-key` header with `TEST_CONTROL_KEY`. Without a
`TEST_CONTROL_KEY` they stay closed.

Test mode creates the account `TEST_ACCOUNT_EMAIL` as a pro account with an active subscription,
signs the feeds with the built-in test key, publishes one release per channel, serves one library
fixture and answers the gateway calls with the fake vendors. The fake models steer the answer:
`fake-llm-fail` and `fake-tts-fail` fail, `fake-llm-slow` and `fake-tts-slow` are slow,
`fake-llm-timeout` and `fake-tts-timeout` run into the timeout, `fake-llm-empty` answers
nothing, the `*-no-usage` models answer without usage figures and the `*-overuse` models report
more usage than was reserved. The allowlists hold `default` for completions and `tts` for speech.

Billing without `STRIPE_SECRET_KEY` uses the built-in fake, and the webhook secret is
`whsec_test_goofs_factory`. A webhook body is signed with HMAC-SHA256 over
`{timestamp}.{body}` and the digest is sent in the `stripe-signature` header as `v1`.

## Examples

    # a local server against a local database
    DATABASE_URL=postgres://postgres@127.0.0.1:5432/goofs_factory \
      cargo run -p goofs-server -- --create-database --print-ready

    # the test fixtures and the fake vendors
    TEST_CONTROL_KEY=local-test-key \
      cargo run -p goofs-server -- --test-mode --bind 127.0.0.1:8787 --print-ready

    # the health of a running server
    curl -s http://127.0.0.1:8787/healthz
