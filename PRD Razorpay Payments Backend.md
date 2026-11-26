# PRD: Razorpay Payments Backend

*ASD Workshop 2 make-up project · Version 1.0 · Written for a vibecoding agent · Deadline: Thursday, 26 Nov 2026, EOD (no late submissions)*

## 1. Overview

Build a **minimal backend service** that lets a client create a payment order through Razorpay, complete the payment, and have the server **cryptographically verify** the result. The project is graded on correct Razorpay integration, specifically payment signature verification and callback/webhook signature verification. Scope is deliberately small: a working, secure, well-documented payment flow beats a feature-rich one.

## 2. Goals

- Create Razorpay orders from the backend (amount handled server-side in paise).
- Verify the **payment signature** returned by Razorpay Checkout.
- Verify the **callback/webhook signature** sent by Razorpay to the server.
- Persist order and payment state so the status is always queryable.
- Ship a public GitHub repo with a clear README so a reviewer can run it in under 5 minutes.

## 3. Non-Goals

- No user authentication, accounts or roles.
- No frontend beyond one optional static test page for manual checkout.
- No refunds, subscriptions, payouts, invoices or multi-currency logic.
- No production deployment requirement (local + test mode is enough; deployment is a bonus).

## 4. Users and Personas

- **Reviewer/Grader**: clones the repo, adds Razorpay **test** keys, runs the server, and exercises the endpoints with curl, Postman or the test page.
- **API Client** (simulated): any caller that creates an order, opens Razorpay Checkout, and sends the result back to the server.

## 5. User Stories

1. As a client, I can create an order for an amount so that I can open Razorpay Checkout.
2. As a client, after paying, I can send the Razorpay response to the server and learn whether the payment is genuine.
3. As the platform, I receive Razorpay's server-to-server webhook and only trust it if its signature is valid.
4. As a reviewer, I can query an order and see its current status (created, paid or failed).
5. As a reviewer, I see tampered or unsigned requests rejected with a clear error.

## 6. Functional Requirements

| ID | Requirement | Priority |
| --- | --- | --- |
| FR-1 | `POST /api/orders` creates a Razorpay order and stores it with status `created`. Returns `order_id`, `amount`, `currency`, `key_id`. | Must |
| FR-2 | `POST /api/payments/verify` accepts `razorpay_order_id`, `razorpay_payment_id`, `razorpay_signature`, verifies the HMAC-SHA256 signature, and marks the order `paid` on success. | Must |
| FR-3 | `POST /api/payments/callback` accepts the same three fields as form-encoded data (Razorpay redirect-style callback), verifies the signature and responds with JSON or a redirect. | Must |
| FR-4 | `POST /api/webhooks/razorpay` verifies `X-Razorpay-Signature` against the **raw** request body and handles `payment.captured`, `payment.failed` and `order.paid`. | Must |
| FR-5 | `GET /api/orders/:id` returns order details and status. | Must |
| FR-6 | `GET /health` returns service status. | Should |
| FR-7 | Webhook handling is idempotent (the same event delivered twice changes nothing the second time). | Should |
| FR-8 | Input validation with consistent JSON error responses. | Should |
| FR-9 | Optional static page `public/index.html` that opens Razorpay Checkout for manual testing. | Could |

## 7. Acceptance Criteria

- Creating an order with a valid amount returns HTTP 201 and a real Razorpay `order_id` (test mode).
- Verifying with a correct signature returns 200 and the order becomes `paid`.
- Verifying with a modified signature, order id or payment id returns 400 and the order is **not** marked paid.
- A webhook with a valid signature returns 200 and updates the order; with an invalid or missing signature returns 400 or 401 and changes nothing.
- Replaying the same webhook event does not duplicate state changes.
- No secret appears in the repository, logs or API responses (except the public `key_id`).
- A fresh clone runs with `npm install`, copying `.env.example` to `.env`, and `npm start`.

## 8. Non-Functional Requirements

- **Security**: secrets only via environment variables; constant-time signature comparison; amount is never trusted from the payment callback.
- **Reliability**: webhook route responds quickly (under 5 seconds) with 200 once the event is accepted.
- **Simplicity**: one service, one database file, minimal dependencies.
- **Observability**: structured console logs for order creation, verification result and webhook receipt (no secrets).

## 9. Success Metrics (Grading Lens)

- Payment signature verification implemented correctly.
- Callback/webhook signature verification implemented correctly.
- End-to-end flow demonstrable in Razorpay test mode.
- Repo is clean, documented and submitted before the deadline.

## 10. Assumptions and Constraints

- Razorpay **test mode** account and keys are available (`rzp_test_...`).
- A public tunnel such as ngrok is available to receive webhooks locally.
- Timeline is same-day: build order should prioritise FR-1 to FR-5 first.

## 11. Deliverables

1. Public GitHub repository containing the source code.
2. `README.md` with setup, environment variables, endpoint list, curl examples and webhook setup steps.
3. `.env.example` (no real secrets).
4. A short test section or script demonstrating signature verification (valid and invalid cases).
5. The GitHub link posted in the Slack thread **before EOD, 26 Nov 2026**.

## 12. Risks

| Risk | Mitigation |
| --- | --- |
| Webhook signature fails because body was parsed as JSON first | Use `express.raw()` on the webhook route and verify against the raw bytes. |
| Wrong signature payload format | Order verification uses \`order\_id + " |
| Secrets leaked to GitHub | `.gitignore` for `.env` and `*.db`; commit only `.env.example`. |
| Running out of time | Ship FR-1 to FR-5 first; treat the rest as polish. |
