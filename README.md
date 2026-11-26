# Razorpay Payments Backend

A minimal Node.js/Express backend that creates [Razorpay](https://razorpay.com) orders, verifies the
**payment signature** returned by Razorpay Checkout, and verifies the **webhook signature** of
server-to-server events. Order state is persisted in SQLite so it can be queried at any time.

Test mode only — this project is not intended for production use.

**Live deployment:** <https://razorpay-rwh2.onrender.com> — demo page at `/`, health at `/health`. See
[Verify it works](#verify-it-works) for copy-paste checks. Free Render instances sleep, so the first
request after a period of inactivity can take up to a minute.

## Features

- `POST /api/orders` — create an order (amount is entered in rupees, stored in paise).
- `POST /api/payments/verify` — verify the Checkout payment signature and mark the order paid.
- `POST /api/payments/callback` — same verification for form-encoded Checkout redirect callbacks.
- `POST /api/webhooks/razorpay` — verify `X-Razorpay-Signature` against the raw body, deduplicate on
  `X-Razorpay-Event-Id`, and handle `payment.captured`, `payment.failed` and `order.paid`.
- `GET /api/orders/:id` — fetch an order and its current status.
- `GET /health` — liveness check.
- `public/index.html` — optional static page for manual Checkout testing.

## Verify it works

Every check below can be run by anyone, in this order. Only the last step (a real payment) needs a
Razorpay test account.

### 1. Install and run the test suite

```bash
npm install
npm test          # expect: Test Files 2 passed, Tests 28 passed
```

### 2. Start the server

```bash
cp .env.example .env    # fill in RAZORPAY_* values
npm start               # http://localhost:3000
curl -s http://localhost:3000/health   # {"status":"ok"}
```

If the process exits with `[config] Invalid environment configuration ...`, a required variable is
missing — that is the intended fail-fast behaviour, not a crash bug.

### 3. Check the API contract (no Razorpay keys required)

```bash
# validation: amount must be a positive number of rupees
curl -s -X POST http://localhost:3000/api/orders \
  -H 'Content-Type: application/json' -d '{"amount": -5}'
# -> 400 {"error":{"code":"VALIDATION_ERROR",...}}

# an unknown order is a 404, not a 500
curl -s http://localhost:3000/api/orders/order_does_not_exist
# -> 404 {"error":{"code":"ORDER_NOT_FOUND",...}}

# an unsigned webhook is rejected
curl -s -o /dev/null -w '%{http_code}\n' -X POST http://localhost:3000/api/webhooks/razorpay \
  -H 'Content-Type: application/json' -d '{"event":"payment.captured"}'
# -> 400
```

### 4. Send a correctly signed webhook (proves HMAC + replay handling)

```bash
set -a; . ./.env; set +a
BODY='{"event":"payment.captured","payload":{"payment":{"entity":{"id":"pay_test123","order_id":"order_test123"}}}}'
SIG=$(node -e 'const c=require("crypto");process.stdout.write(c.createHmac("sha256",process.env.RAZORPAY_WEBHOOK_SECRET).update(process.argv[1]).digest("hex"))' "$BODY")

curl -s -X POST http://localhost:3000/api/webhooks/razorpay \
  -H 'Content-Type: application/json' \
  -H "X-Razorpay-Signature: $SIG" \
  -H 'X-Razorpay-Event-Id: evt_demo_1' \
  --data "$BODY"
# -> 200 {"received":true}
# repeat the same command -> 200 {"received":true,"duplicate":true}
```

Change one byte of `$BODY` after signing and the response becomes `400 INVALID_SIGNATURE`.

### 5. Real payment end-to-end

Open `/`, enter an amount and click **Pay with Razorpay**, then pay with the test card
`4111 1111 1111 1111` (any future expiry, any CVV). The page shows the verification result and
`GET /api/orders/<order_id>` returns `"status": "paid"`.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| **Pay with Razorpay** does nothing; browser console shows a Content-Security-Policy error | The page's CSP must allow `checkout.razorpay.com` and Razorpay's `api.razorpay.com` iframe — the policy in `src/app.js` does this. A cached older build still has the restrictive default. | Hard-reload the page; redeploy if you run an old commit. |
| Clicking the button shows `PAYMENT_PROVIDER_ERROR` (502) | `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` are placeholders or invalid. | Put real `rzp_test_...` keys in `.env` (or the host's env settings) and restart. |
| Deploy fails, logs show `[config] Invalid environment configuration` then `Exited with status 1` | A required variable is unset on the host. `.env` is never uploaded and is not read there. | Set `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET` in the dashboard, then redeploy. |
| `no open ports detected` | The process exited before listening (same config error as above). | Same fix; do not set `PORT` yourself. |
| Webhook returns `400 INVALID_SIGNATURE` | The secret used to sign differs from `RAZORPAY_WEBHOOK_SECRET`, or a proxy re-serialised the body. | Copy the exact value from the Razorpay webhook configuration; the app hashes the raw bytes. |
| Order shows `created` after a successful payment | Webhook not reachable (localhost without a tunnel) and the browser never called `/api/payments/verify`. | Use the demo page, or expose the server with a tunnel for webhooks. |

## Prerequisites

- Node.js 18 or newer
- A Razorpay **test mode** account with a key id (`rzp_test_...`) and key secret
- Optional: [ngrok](https://ngrok.com) (or another tunnel) to receive webhooks locally

## Setup

```bash
npm install
cp .env.example .env      # then fill in your Razorpay test keys
npm start                 # http://localhost:3000
```

The server exits immediately with a clear message if a required Razorpay variable is missing.

### Environment variables

| Variable | Purpose |
| --- | --- |
| `PORT` | Server port (default `3000`) |
| `RAZORPAY_KEY_ID` | Test key id (`rzp_test_...`); returned to the client by `POST /api/orders` |
| `RAZORPAY_KEY_SECRET` | Used for order creation and payment signature verification. Never expose. |
| `RAZORPAY_WEBHOOK_SECRET` | Secret configured on the Razorpay webhook. Distinct from the key secret. |
| `DATABASE_PATH` | SQLite file path (default `./data.db`) |
| `CALLBACK_REDIRECT_URL` | Optional. When set, `/api/payments/callback` responds with a `302` to this URL with `?status=success\|failed` instead of JSON. |

`.env` and `*.db` are git-ignored. Only `.env.example` is committed.

## API

All responses are JSON. Errors use the shape:

```json
{ "error": { "code": "STRING", "message": "STRING" } }
```

| Case | Status | Code |
| --- | --- | --- |
| Validation failure | 400 | `VALIDATION_ERROR` |
| Signature mismatch | 400 | `INVALID_SIGNATURE` |
| Order not found | 404 | `ORDER_NOT_FOUND` |
| Razorpay API failure | 502 | `PAYMENT_PROVIDER_ERROR` |
| Unexpected error | 500 | `INTERNAL_ERROR` |

### Create an order

`POST /api/orders` — amount in rupees (max two decimals), optional `currency` (default `INR`) and `notes`.

```bash
curl -s -X POST http://localhost:3000/api/orders \
  -H "Content-Type: application/json" \
  -d '{"amount": 499, "currency": "INR"}'
```

```json
{
  "order_id": "order_Abc123",
  "amount": 49900,
  "currency": "INR",
  "key_id": "rzp_test_xxx",
  "status": "created"
}
```

The server converts rupees to paise with `Math.round(amount * 100)` and never accepts an amount
from the payment callback.

### Verify a payment

`POST /api/payments/verify` with the three fields Razorpay Checkout returns in its `handler`:

```bash
curl -s -X POST http://localhost:3000/api/payments/verify \
  -H "Content-Type: application/json" \
  -d '{
    "razorpay_order_id": "order_Abc123",
    "razorpay_payment_id": "pay_Xyz789",
    "razorpay_signature": "<signature from checkout>"
  }'
```

Success: `200 { "verified": true, "order_id": "order_Abc123", "status": "paid" }`.
A modified order id, payment id or signature returns `400 INVALID_SIGNATURE` and does not change
the stored order. Re-sending a valid verification for the same payment is idempotent.

### Checkout redirect callback

`POST /api/payments/callback` accepts `application/x-www-form-urlencoded` data with the same three
fields (use this as the Checkout `callback_url`). It returns JSON, or a `302` when
`CALLBACK_REDIRECT_URL` is configured.

```bash
curl -s -X POST http://localhost:3000/api/payments/callback \
  --data-urlencode "razorpay_order_id=order_Abc123" \
  --data-urlencode "razorpay_payment_id=pay_Xyz789" \
  --data-urlencode "razorpay_signature=<signature from checkout>"
```

### Get an order

```bash
curl -s http://localhost:3000/api/orders/order_Abc123
```

```json
{
  "id": 1,
  "order_id": "order_Abc123",
  "amount": 49900,
  "currency": "INR",
  "receipt": "rcpt_m8x1k2ab12cd34ef",
  "status": "paid",
  "payment_id": "pay_Xyz789",
  "created_at": "2026-11-26T10:00:00.000Z",
  "updated_at": "2026-11-26T10:01:00.000Z"
}
```

### Health

```bash
curl -s http://localhost:3000/health   # {"status":"ok"}
```

## How signature verification works

Both checks use HMAC-SHA256 and a constant-time comparison (`crypto.timingSafeEqual`).

- **Payment signature:** `HMAC_SHA256(razorpay_order_id + "|" + razorpay_payment_id, RAZORPAY_KEY_SECRET)`,
  hex encoded, compared with `razorpay_signature`.
- **Webhook signature:** `HMAC_SHA256(raw request body bytes, RAZORPAY_WEBHOOK_SECRET)`, hex encoded,
  compared with the `X-Razorpay-Signature` header.

The webhook route is mounted with `express.raw({ type: "application/json" })` **before** any global
JSON parser so the signature is computed over the exact bytes Razorpay sent. Parsed JSON is never
re-stringified for verification.

Webhook events are deduplicated on `X-Razorpay-Event-Id` (falling back to a SHA-256 hash of the raw
body): a replayed event returns `200 { "received": true, "duplicate": true }` and changes nothing.
`payment.failed` never downgrades an order that is already `paid`.

## Webhooks with ngrok

1. Start the server: `npm start`.
2. Start a tunnel: `ngrok http 3000`.
3. In the Razorpay Dashboard (Test mode) → **Settings → Webhooks**, add
   `https://<your-id>.ngrok.app/api/webhooks/razorpay`.
4. Set a webhook secret and copy it into `RAZORPAY_WEBHOOK_SECRET` in `.env` (restart the server).
5. Subscribe to `payment.captured`, `payment.failed` and `order.paid`.

Razorpay retries non-2xx responses, so accepted events are acknowledged with `200` immediately.
Invalid or missing signatures receive `400` and no state is changed.

## Deploying to Render (optional)

`.env` is git-ignored, so a host never reads it — set the same variables in the hosting dashboard
(Render: **Service → Environment → Add Environment Variable**):

| Key | Value |
| --- | --- |
| `RAZORPAY_KEY_ID` | your `rzp_test_...` key id |
| `RAZORPAY_KEY_SECRET` | your test key secret |
| `RAZORPAY_WEBHOOK_SECRET` | the secret configured on the Razorpay webhook |
| `DATABASE_PATH` | `/var/data/data.db` when a persistent disk is mounted at `/var/data` |

Without those variables the process exits with `[config] Invalid environment configuration ...` and
Render reports the deploy as failed.

Render's default filesystem is ephemeral: with the default `DATABASE_PATH=./data.db` the SQLite file
is recreated on every deploy or restart, so order history is lost. Mount a disk and point
`DATABASE_PATH` at it if orders must survive restarts. Do not set `PORT` — Render injects it.

## Manual end-to-end test

1. `npm start`, open `http://localhost:3000/`.
2. Enter an amount and click **Pay with Razorpay** — the page creates an order, opens Checkout and
   posts the result to `/api/payments/verify`.
3. Pay with a Razorpay test card (`4111 1111 1111 1111`, any future expiry, any CVV) or test UPI.
4. Confirm the page shows `verified: true` and `GET /api/orders/:id` reports `paid`.

## Tests

```bash
npm test
```

- `tests/signature.test.js` — valid and tampered payment/webhook signatures, missing inputs.
- `tests/api.test.js` — order creation, verification, callbacks, webhook handling, duplicate event
  replay, CSP headers for the checkout page and error paths, using an in-memory SQLite database and a
  mocked Razorpay client.

## Project structure

```
src/
  server.js              # bootstraps app, listens on PORT
  app.js                 # express app, middleware order, route mounting
  config.js              # loads and validates env vars
  db.js                  # sqlite init + schema
  razorpay.js            # Razorpay SDK client
  routes/                # orders, payments, webhooks
  services/signature.js  # pure HMAC verification functions
  services/orderRepo.js  # db access for orders and webhook events
  middleware/errorHandler.js
public/index.html        # optional manual checkout page
tests/                   # signature + API tests
```

## Notes

- Only test-mode keys are used; real customer data should never be sent to this service.
- Security headers come from `helmet`, with an explicit Content-Security-Policy that permits Razorpay
  Checkout (script, iframe and API origins) and keeps `default-src 'self'`. `upgrade-insecure-requests`
  is intentionally omitted so the demo page also works over plain http on localhost.
- `app.set('trust proxy', 1)` makes rate limiting key off the real client IP behind a single hosting
  proxy (Render); without it every visitor shares one 120 req/min bucket.
- Secrets come exclusively from the environment and are never returned by the API or written to logs.
- `better-sqlite3` is used for storage; the schema and repository interface keep persistence isolated
  from the routes, so it can be swapped for another store if needed.
