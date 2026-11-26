# Razorpay Payments Backend

A minimal Node.js/Express backend that creates [Razorpay](https://razorpay.com) orders, verifies the
**payment signature** returned by Razorpay Checkout, and verifies the **webhook signature** of
server-to-server events. Order state is persisted in SQLite so it can be queried at any time.

Test mode only — this project is not intended for production use.

## Features

- `POST /api/orders` — create an order (amount is entered in rupees, stored in paise).
- `POST /api/payments/verify` — verify the Checkout payment signature and mark the order paid.
- `POST /api/payments/callback` — same verification for form-encoded Checkout redirect callbacks.
- `POST /api/webhooks/razorpay` — verify `X-Razorpay-Signature` against the raw body, deduplicate on
  `X-Razorpay-Event-Id`, and handle `payment.captured`, `payment.failed` and `order.paid`.
- `GET /api/orders/:id` — fetch an order and its current status.
- `GET /health` — liveness check.
- `public/index.html` — optional static page for manual Checkout testing.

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
  replay and error paths, using an in-memory SQLite database and a mocked Razorpay client.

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
- Secrets come exclusively from the environment and are never returned by the API or written to logs.
- `better-sqlite3` is used for storage; the schema and repository interface keep persistence isolated
  from the routes, so it can be swapped for another store if needed.
