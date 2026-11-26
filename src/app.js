'use strict';

const path = require('path');
const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');

const { createOrdersRouter } = require('./routes/orders');
const { createPaymentsRouter } = require('./routes/payments');
const { createWebhooksRouter } = require('./routes/webhooks');
const { notFound, errorHandler } = require('./middleware/errorHandler');

/**
 * Build the Express app from injected dependencies so tests can supply an
 * in-memory repository and a mocked Razorpay client.
 */
function createApp({ repo, razorpay, config }) {
  const app = express();

  app.use(helmet());

  // 1. Webhook first, with a raw body parser scoped to this path only.
  //    Any global express.json() before this would break signature verification.
  app.use(
    '/api/webhooks',
    express.raw({ type: 'application/json' }),
    createWebhooksRouter({ repo, config })
  );

  // 2. JSON for everything else.
  app.use(express.json());

  // 3. Basic rate limit for non-webhook API routes.
  app.use(
    '/api',
    rateLimit({
      windowMs: 60 * 1000,
      limit: 120,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      message: { error: { code: 'RATE_LIMITED', message: 'Too many requests' } },
    })
  );

  app.get('/health', (req, res) => {
    res.json({ status: 'ok' });
  });

  app.use('/api/orders', createOrdersRouter({ repo, razorpay, config }));
  app.use('/api/payments', createPaymentsRouter({ repo, config }));

  app.use(express.static(path.join(__dirname, '..', 'public')));

  app.use(notFound);
  app.use(errorHandler);

  return app;
}

module.exports = { createApp };
