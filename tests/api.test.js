import crypto from 'node:crypto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import * as appModule from '../src/app.js';
import * as dbModule from '../src/db.js';
import * as repoModule from '../src/services/orderRepo.js';

const { createApp } = appModule;
const { createDatabase } = dbModule;
const { createOrderRepo } = repoModule;

const KEY_SECRET = 'test_key_secret';
const WEBHOOK_SECRET = 'test_webhook_secret';
const KEY_ID = 'rzp_test_abcdef';

function paymentSignature(orderId, paymentId) {
  return crypto.createHmac('sha256', KEY_SECRET).update(`${orderId}|${paymentId}`).digest('hex');
}

function webhookSignature(rawBody) {
  return crypto.createHmac('sha256', WEBHOOK_SECRET).update(rawBody).digest('hex');
}

let ctx;

beforeEach(() => {
  const db = createDatabase(':memory:');
  const repo = createOrderRepo(db);
  const config = {
    keyId: KEY_ID,
    keySecret: KEY_SECRET,
    webhookSecret: WEBHOOK_SECRET,
    callbackRedirectUrl: null,
  };
  const razorpay = {
    orders: {
      create: vi.fn(async (options) => ({
        id: 'order_test123',
        amount: options.amount,
        currency: options.currency,
      })),
    },
  };

  const app = createApp({ repo, razorpay, config });
  ctx = { app, db, repo, config, razorpay };

  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  ctx.db.close();
});

async function createOrder(app, amount = 499) {
  const res = await request(app).post('/api/orders').send({ amount }).expect(201);
  return res.body;
}

describe('GET /health', () => {
  it('returns ok', async () => {
    const res = await request(ctx.app).get('/health').expect(200);
    expect(res.body).toEqual({ status: 'ok' });
  });
});

describe('POST /api/orders', () => {
  it('creates a Razorpay order in paise and stores it as created', async () => {
    const res = await request(ctx.app)
      .post('/api/orders')
      .send({ amount: 499, currency: 'INR' })
      .expect(201);

    expect(res.body).toMatchObject({
      order_id: 'order_test123',
      amount: 49900,
      currency: 'INR',
      key_id: KEY_ID,
      status: 'created',
    });

    expect(ctx.razorpay.orders.create).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 49900, currency: 'INR' })
    );

    const stored = ctx.repo.getOrder('order_test123');
    expect(stored.status).toBe('created');
    expect(stored.amount).toBe(49900);
  });

  it('rejects a non-numeric amount with 400 VALIDATION_ERROR', async () => {
    const res = await request(ctx.app).post('/api/orders').send({ amount: 'free' }).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.message).toContain('amount must be a number in rupees');
    expect(ctx.repo.getOrder('order_test123')).toBeNull();
  });

  it('returns 502 when Razorpay rejects the order', async () => {
    ctx.razorpay.orders.create.mockRejectedValueOnce(new Error('bad request'));
    const res = await request(ctx.app).post('/api/orders').send({ amount: 499 }).expect(502);
    expect(res.body.error.code).toBe('PAYMENT_PROVIDER_ERROR');
  });
});

describe('helmet CSP for the demo checkout page', () => {
  it('allows Razorpay Checkout scripts and frames', async () => {
    const res = await request(ctx.app).get('/').expect(200);
    const csp = res.headers['content-security-policy'];
    expect(csp).toContain('https://checkout.razorpay.com');
    expect(csp).toMatch(/frame-src[^;]*https:\/\/api\.razorpay\.com/);
    // upgrade-insecure-requests would rewrite the page's own API calls to https.
    expect(csp).not.toContain('upgrade-insecure-requests');
  });
});

describe('GET /api/orders/:id', () => {
  it('returns the stored order', async () => {
    await createOrder(ctx.app);
    const res = await request(ctx.app).get('/api/orders/order_test123').expect(200);
    expect(res.body.status).toBe('created');
    expect(res.body.order_id).toBe('order_test123');
  });

  it('returns 404 for an unknown order', async () => {
    const res = await request(ctx.app).get('/api/orders/order_missing').expect(404);
    expect(res.body.error.code).toBe('ORDER_NOT_FOUND');
  });
});

describe('POST /api/payments/verify', () => {
  it('marks the order paid for a valid signature and is idempotent', async () => {
    await createOrder(ctx.app);
    const body = {
      razorpay_order_id: 'order_test123',
      razorpay_payment_id: 'pay_test456',
      razorpay_signature: paymentSignature('order_test123', 'pay_test456'),
    };

    const res = await request(ctx.app).post('/api/payments/verify').send(body).expect(200);
    expect(res.body).toEqual({ verified: true, order_id: 'order_test123', status: 'paid' });

    const stored = ctx.repo.getOrder('order_test123');
    expect(stored.status).toBe('paid');
    expect(stored.payment_id).toBe('pay_test456');

    const again = await request(ctx.app).post('/api/payments/verify').send(body).expect(200);
    expect(again.body.verified).toBe(true);
    expect(ctx.repo.getOrder('order_test123').status).toBe('paid');
  });

  it('rejects a tampered signature and leaves the order unchanged', async () => {
    await createOrder(ctx.app);
    const res = await request(ctx.app)
      .post('/api/payments/verify')
      .send({
        razorpay_order_id: 'order_test123',
        razorpay_payment_id: 'pay_test456',
        razorpay_signature: paymentSignature('order_test123', 'pay_other'),
      })
      .expect(400);

    expect(res.body.error.code).toBe('INVALID_SIGNATURE');
    expect(ctx.repo.getOrder('order_test123').status).toBe('created');
  });

  it('returns 404 for an unknown order', async () => {
    const res = await request(ctx.app)
      .post('/api/payments/verify')
      .send({
        razorpay_order_id: 'order_missing',
        razorpay_payment_id: 'pay_test456',
        razorpay_signature: paymentSignature('order_missing', 'pay_test456'),
      })
      .expect(404);
    expect(res.body.error.code).toBe('ORDER_NOT_FOUND');
  });
});

describe('POST /api/payments/callback', () => {
  it('accepts form-encoded callback data and marks the order paid', async () => {
    await createOrder(ctx.app);
    const res = await request(ctx.app)
      .post('/api/payments/callback')
      .type('form')
      .send({
        razorpay_order_id: 'order_test123',
        razorpay_payment_id: 'pay_test456',
        razorpay_signature: paymentSignature('order_test123', 'pay_test456'),
      })
      .expect(200);

    expect(res.body).toEqual({ verified: true, status: 'success' });
    expect(ctx.repo.getOrder('order_test123').status).toBe('paid');
  });
});

describe('POST /api/webhooks/razorpay', () => {
  function webhookBody(eventType, orderId = 'order_test123') {
    return JSON.stringify({
      event: eventType,
      payload: { payment: { entity: { id: 'pay_test456', order_id: orderId } } },
    });
  }

  it('marks the order paid for a valid payment.captured event', async () => {
    await createOrder(ctx.app);
    const raw = webhookBody('payment.captured');

    const res = await request(ctx.app)
      .post('/api/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', webhookSignature(raw))
      .set('X-Razorpay-Event-Id', 'evt_1')
      .send(raw)
      .expect(200);

    expect(res.body).toEqual({ received: true });

    const stored = ctx.repo.getOrder('order_test123');
    expect(stored.status).toBe('paid');
    expect(stored.payment_id).toBe('pay_test456');
  });

  it('rejects an invalid signature and changes nothing', async () => {
    await createOrder(ctx.app);
    const raw = webhookBody('payment.captured');

    const res = await request(ctx.app)
      .post('/api/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', webhookSignature('{"event":"tampered"}'))
      .set('X-Razorpay-Event-Id', 'evt_1')
      .send(raw)
      .expect(400);

    expect(res.body.error.code).toBe('INVALID_SIGNATURE');
    expect(ctx.repo.getOrder('order_test123').status).toBe('created');
  });

  it('rejects a missing signature and changes nothing', async () => {
    await createOrder(ctx.app);
    const raw = webhookBody('payment.captured');

    await request(ctx.app)
      .post('/api/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Event-Id', 'evt_1')
      .send(raw)
      .expect(400);

    expect(ctx.repo.getOrder('order_test123').status).toBe('created');
  });

  it('handles payment.failed without downgrading a paid order', async () => {
    await createOrder(ctx.app);
    const paidRaw = webhookBody('payment.captured');
    await request(ctx.app)
      .post('/api/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', webhookSignature(paidRaw))
      .set('X-Razorpay-Event-Id', 'evt_paid')
      .send(paidRaw)
      .expect(200);

    const failedRaw = webhookBody('payment.failed');
    await request(ctx.app)
      .post('/api/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', webhookSignature(failedRaw))
      .set('X-Razorpay-Event-Id', 'evt_failed')
      .send(failedRaw)
      .expect(200);

    expect(ctx.repo.getOrder('order_test123').status).toBe('paid');
  });

  it('acknowledges a duplicate event id without processing it twice', async () => {
    await createOrder(ctx.app);
    const raw = webhookBody('payment.captured');
    const signature = webhookSignature(raw);

    await request(ctx.app)
      .post('/api/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', signature)
      .set('X-Razorpay-Event-Id', 'evt_dup')
      .send(raw)
      .expect(200);

    // Force the order back to "created" so a second processing pass would be visible.
    ctx.db.prepare("UPDATE orders SET status = 'created', razorpay_payment_id = NULL WHERE razorpay_order_id = ?")
      .run('order_test123');

    const res = await request(ctx.app)
      .post('/api/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', signature)
      .set('X-Razorpay-Event-Id', 'evt_dup')
      .send(raw)
      .expect(200);

    expect(res.body).toEqual({ received: true, duplicate: true });
    expect(ctx.repo.getOrder('order_test123').status).toBe('created');
  });

  it('does not clear the payment id when order.paid has no payment entity', async () => {
    await createOrder(ctx.app);
    await request(ctx.app)
      .post('/api/payments/verify')
      .send({
        razorpay_order_id: 'order_test123',
        razorpay_payment_id: 'pay_test456',
        razorpay_signature: paymentSignature('order_test123', 'pay_test456'),
      })
      .expect(200);

    const raw = JSON.stringify({
      event: 'order.paid',
      payload: { order: { entity: { id: 'order_test123' } } },
    });
    await request(ctx.app)
      .post('/api/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', webhookSignature(raw))
      .set('X-Razorpay-Event-Id', 'evt_order_paid')
      .send(raw)
      .expect(200);

    const stored = ctx.repo.getOrder('order_test123');
    expect(stored.status).toBe('paid');
    expect(stored.payment_id).toBe('pay_test456');
  });

  it('acknowledges unhandled event types', async () => {
    const raw = JSON.stringify({ event: 'refund.created', payload: {} });
    const res = await request(ctx.app)
      .post('/api/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', webhookSignature(raw))
      .set('X-Razorpay-Event-Id', 'evt_refund')
      .send(raw)
      .expect(200);
    expect(res.body.received).toBe(true);
  });
});
