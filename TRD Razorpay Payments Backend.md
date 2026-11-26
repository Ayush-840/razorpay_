# TRD: Razorpay Payments Backend

*Technical Requirements Document · Companion to the PRD · Written for a vibecoding agent · Build in the order given in section 14*

## 1. Agent Instructions (Read First)

- Build exactly what is specified here. Do not add auth, a frontend framework, refunds or extra services.
- Never hardcode secrets. Read everything from `process.env`.
- Signature checks are the core of the grade: implement them exactly as in section 8 and cover them with tests.
- Keep the code small, readable and commented where Razorpay behaviour is non-obvious.
- Finish with a README and `.env.example`, then confirm the definition of done in section 15.

## 2. Tech Stack

| Concern | Choice |
| --- | --- |
| Runtime | Node.js 18+ (LTS) |
| Framework | Express 4 |
| Payments SDK | `razorpay` (official npm package) |
| Database | SQLite via `better-sqlite3` (single file, zero setup) |
| Validation | `zod` |
| Config | `dotenv` |
| Testing | `vitest` or `jest` plus `supertest` |
| Crypto | Node built-in `crypto` (HMAC SHA256, `timingSafeEqual`) |

If `better-sqlite3` fails to install, fall back to an in-memory `Map` behind the same repository interface and note it in the README.

## 3. Project Structure

```
razorpay-backend/
  src/
    server.js            # bootstraps app, listens on PORT
    app.js               # express app, middleware, route mounting
    config.js            # loads and validates env vars
    db.js                # sqlite init + schema
    razorpay.js          # Razorpay SDK client instance
    routes/
      orders.js          # POST /api/orders, GET /api/orders/:id
      payments.js        # POST /api/payments/verify, /callback
      webhooks.js        # POST /api/webhooks/razorpay
    services/
      signature.js       # pure verification functions
      orderRepo.js       # db access for orders and webhook events
    middleware/
      errorHandler.js
  public/index.html      # optional manual checkout page
  tests/
    signature.test.js
    api.test.js
  .env.example
  .gitignore
  package.json
  README.md
```

## 4. Environment Variables

| Variable | Purpose |
| --- | --- |
| `PORT` | Server port (default 3000) |
| `RAZORPAY_KEY_ID` | Test key id (`rzp_test_...`), safe to return to the client |
| `RAZORPAY_KEY_SECRET` | Used for order creation and payment signature verification. Never expose. |
| `RAZORPAY_WEBHOOK_SECRET` | Secret configured on the Razorpay webhook. Distinct from the key secret. |
| `DATABASE_PATH` | SQLite file path (default `./data.db`) |

`config.js` must exit with a clear error if any required Razorpay variable is missing.

## 5. Data Model

**orders**

| Column | Type | Notes |
| --- | --- | --- |
| `id` | INTEGER PK | Internal id |
| `razorpay_order_id` | TEXT UNIQUE | e.g. `order_Abc123` |
| `amount` | INTEGER | In paise (INR 499 = 49900) |
| `currency` | TEXT | Default `INR` |
| `receipt` | TEXT | Server-generated, max 40 chars |
| `status` | TEXT | `created`, `paid`, `failed` |
| `razorpay_payment_id` | TEXT NULL | Set after verification or webhook |
| `razorpay_signature` | TEXT NULL | Stored for audit |
| `created_at`, `updated_at` | TEXT | ISO timestamps |

**webhook\_events**

| Column | Type | Notes |
| --- | --- | --- |
| `event_id` | TEXT PK | From `X-Razorpay-Event-Id` header |
| `event_type` | TEXT | e.g. `payment.captured` |
| `payload` | TEXT | Raw JSON body |
| `received_at` | TEXT | ISO timestamp |

Inserting an existing `event_id` must be treated as a duplicate: respond 200 and skip processing.

## 6. API Specification

All responses are JSON. Errors use the shape `{ "error": { "code": "STRING", "message": "STRING" } }`.

### 6.1 POST /api/orders

Request body: `{ "amount": 499, "currency": "INR", "notes": { } }` where `amount` is in **rupees** from the client (positive number, max 2 decimals). The server converts to paise with `Math.round(amount * 100)`.

Behaviour: validate, call `razorpay.orders.create({ amount, currency, receipt, notes })`, insert a row with status `created`, and return **201**:

```json
{ "order_id": "order_Abc123", "amount": 49900, "currency": "INR", "key_id": "rzp_test_xxx", "status": "created" }
```

Errors: 400 on validation failure, 502 if Razorpay rejects the request.

### 6.2 POST /api/payments/verify

Request body: `{ "razorpay_order_id", "razorpay_payment_id", "razorpay_signature" }`.

Behaviour: look up the order (404 if unknown), compute and compare the signature (section 8.1). On success set status `paid`, store payment id and signature, return 200 `{ "verified": true, "order_id": "...", "status": "paid" }`. On mismatch return **400** `{ "error": { "code": "INVALID_SIGNATURE" } }` and leave the order unchanged. If already `paid` with the same payment id, return 200 (idempotent).

### 6.3 POST /api/payments/callback

Accepts `application/x-www-form-urlencoded` (Razorpay Checkout `callback_url` redirect mode posts these three fields). Mount `express.urlencoded({ extended: false })` on this route. Uses the same verification logic as 6.2. Returns JSON, or if `?redirect=` is configured via env `CALLBACK_REDIRECT_URL`, a 302 to that URL with `?status=success|failed`. Keep the redirect optional.

### 6.4 POST /api/webhooks/razorpay

Mount `express.raw({ type: "application/json" })` **on this route only**, before any global JSON parser, so `req.body` is a Buffer of the exact bytes Razorpay sent.

Behaviour: read `X-Razorpay-Signature`, verify against the raw body with `RAZORPAY_WEBHOOK_SECRET` (section 8.2). Invalid or missing: return 400 and do nothing. Valid: dedupe on `X-Razorpay-Event-Id`, parse JSON, then handle:

- `payment.captured` or `order.paid`: find the order by `payload.payment.entity.order_id` (or `payload.order.entity.id`), set `paid`, store the payment id.
- `payment.failed`: set `failed` only if the order is not already `paid`.
- Any other event: acknowledge with 200 and ignore.

Always return 200 quickly for accepted events, since Razorpay retries on non-2xx responses.

### 6.5 GET /api/orders/:id

`:id` is the `razorpay_order_id`. Returns the stored order or 404.

### 6.6 GET /health

Returns `{ "status": "ok" }`.

## 7. Middleware Order in app.js

1. Webhook route with `express.raw()` mounted first.
2. `express.json()` for all other routes.
3. `express.urlencoded()` where needed (callback route).
4. Route modules, then a 404 handler, then the error handler.

Getting step 1 wrong is the most common cause of webhook signature failures.

## 8. Signature Verification (Core Logic)

Put these in `services/signature.js` as pure, individually testable functions.

### 8.1 Payment signature

Expected signature = HMAC-SHA256 of the string `razorpay_order_id + "|" + razorpay_payment_id`, keyed with `RAZORPAY_KEY_SECRET`, hex encoded.

```js
const crypto = require("crypto");

function safeEqualHex(a, b) {
  const ab = Buffer.from(a || "", "utf8");
  const bb = Buffer.from(b || "", "utf8");
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

function verifyPaymentSignature({ orderId, paymentId, signature }, keySecret) {
  const expected = crypto
    .createHmac("sha256", keySecret)
    .update(`${orderId}|${paymentId}`)
    .digest("hex");
  return safeEqualHex(expected, signature);
}
```

### 8.2 Webhook signature

Expected signature = HMAC-SHA256 of the **raw request body bytes**, keyed with `RAZORPAY_WEBHOOK_SECRET`, hex encoded, compared with the `X-Razorpay-Signature` header.

```js
function verifyWebhookSignature(rawBody, signature, webhookSecret) {
  const expected = crypto
    .createHmac("sha256", webhookSecret)
    .update(rawBody)
    .digest("hex");
  return safeEqualHex(expected, signature);
}
```

Rules: never re-stringify parsed JSON for webhook verification; never use `===` for comparison; never log secrets or full signatures. The SDK helpers `validatePaymentSignature` and `validateWebhookSignature` (from `razorpay/dist/utils/razorpay-utils`) are an acceptable alternative, but the manual version above shows the mechanics clearly.

## 9. Security Requirements

- Secrets only from env; `.env` and `*.db` listed in `.gitignore`.
- Server converts and owns the amount; the amount from callbacks is never trusted.
- Validate every body with `zod`; reject unknown shapes with 400.
- Add `helmet` and a basic rate limit (for example `express-rate-limit`) on non-webhook routes, optional but cheap.
- Error responses must not leak stack traces or SDK internals.

## 10. Error Handling

| Case | Status | Code |
| --- | --- | --- |
| Validation failure | 400 | `VALIDATION_ERROR` |
| Signature mismatch | 400 | `INVALID_SIGNATURE` |
| Order not found | 404 | `ORDER_NOT_FOUND` |
| Razorpay API failure | 502 | `PAYMENT_PROVIDER_ERROR` |
| Unexpected error | 500 | `INTERNAL_ERROR` |

## 11. Testing Requirements

**Unit tests (`signature.test.js`)**

- Valid payment signature returns true (generate the expected value in the test using the same HMAC recipe).
- Tampered order id, payment id or signature returns false.
- Valid webhook signature over a sample raw body returns true; changing one byte of the body returns false.
- Missing or empty signature returns false without throwing.

**API tests (`api.test.js`, with Razorpay client mocked)**

- Create order returns 201 and a stored `created` row.
- Verify with valid signature returns 200 and sets `paid`; invalid returns 400 and leaves status unchanged.
- Webhook with valid signature updates the order; invalid returns 400; duplicate event id returns 200 with no second update.

**Manual end-to-end (test mode)**

1. Start the server and create an order via curl.
2. Open `public/index.html` (or Razorpay Checkout) with the returned order id and `key_id`, and pay using Razorpay test card or UPI details.
3. Confirm the handler response is posted to `/api/payments/verify` and the order becomes `paid`.
4. Run `ngrok http 3000`, add the webhook URL `https://<id>.ngrok.app/api/webhooks/razorpay` in Razorpay Dashboard (Test mode) with events `payment.captured`, `payment.failed`, `order.paid`, set the webhook secret, and confirm delivery returns 200.

## 12. Optional Test Page (public/index.html)

Serve statically from Express. The page asks for an amount, calls `POST /api/orders`, loads `https://checkout.razorpay.com/v1/checkout.js`, opens Checkout with `key`, `order_id`, `amount`, `currency`, and in the `handler` callback posts the three Razorpay fields to `/api/payments/verify`, then displays the result. Keep it under roughly 60 lines with no build step.

## 13. README Requirements

The README must contain: project summary, prerequisites, setup steps (`npm install`, copy `.env.example`, `npm start`), env variable table, endpoint list with curl examples, how signature verification works (a few lines), webhook setup with ngrok, how to run tests, and a note that only test-mode keys are used.

## 14. Build Order (Time-Boxed)

1. Scaffold project, config, `.gitignore`, `.env.example`, health route. (15 min)
2. DB schema and repository. (15 min)
3. `POST /api/orders` with the Razorpay SDK. (20 min)
4. `signature.js` plus unit tests. (20 min)
5. `POST /api/payments/verify` and `/callback`. (20 min)
6. Webhook route with raw body, dedupe and event handling. (30 min)
7. `GET /api/orders/:id`, error handler, validation. (15 min)
8. Manual end-to-end test with ngrok, optional test page. (30 min)
9. README, final cleanup, push to GitHub. (20 min)

## 15. Definition of Done

- All endpoints in section 6 work against Razorpay test mode.
- Payment and webhook signature verification pass valid cases and reject tampered ones, covered by automated tests.
- No secrets in the repo or git history; `.env.example` is present.
- README lets a stranger run the project in under 5 minutes.
- Public GitHub repo link posted in the Slack thread **before EOD on Thursday, 26 November 2026**. Late submissions will not be accepted, so push early and post the link, then polish if time remains.
