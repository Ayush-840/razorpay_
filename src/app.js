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
// Razorpay Checkout is loaded by the demo page at "/" and opens its modal in an
// iframe served from api.razorpay.com. Helmet's default policy (script-src
// 'self', frame-src falling back to default-src 'self') blocks all of that, and
// its default upgrade-insecure-requests rewrites requests to https so the demo
// page cannot talk to the API when served over plain http (e.g. localhost).
// The policy is therefore spelled out explicitly here.
const RAZORPAY_SCRIPT_ORIGINS = ['https://checkout.razorpay.com', 'https://api.razorpay.com'];

const CSP_DIRECTIVES = {
  'default-src': ["'self'"],
  'base-uri': ["'self'"],
  'object-src': ["'none'"],
  // 'unsafe-inline' is needed for the demo page's own inline script block.
  'script-src': ["'self'", "'unsafe-inline'", ...RAZORPAY_SCRIPT_ORIGINS],
  'style-src': ["'self'", "'unsafe-inline'", ...RAZORPAY_SCRIPT_ORIGINS],
  'img-src': ["'self'", 'data:', 'https://*.razorpay.com'],
  'font-src': ["'self'", 'data:', 'https://*.razorpay.com'],
  'connect-src': ["'self'", 'https://api.razorpay.com', 'https://lumberjack.razorpay.com'],
  'frame-src': ["'self'", ...RAZORPAY_SCRIPT_ORIGINS],
  'form-action': ["'self'", 'https://api.razorpay.com'],
  'frame-ancestors': ["'self'"],
};

function createApp({ repo, razorpay, config }) {
  const app = express();

  // Render (like most hosts) terminates TLS in front of the app, so without
  // trusting exactly one proxy hop every request looks like it came from the
  // load balancer and express-rate-limit would bucket all visitors together.
  app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: { useDefaults: false, directives: CSP_DIRECTIVES },
    })
  );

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

module.exports = { createApp, CSP_DIRECTIVES };
