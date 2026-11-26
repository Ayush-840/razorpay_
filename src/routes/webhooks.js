'use strict';

const crypto = require('crypto');
const express = require('express');
const { verifyWebhookSignature } = require('../services/signature');

function resolveOrderId(payload) {
  return (
    (payload && payload.payment && payload.payment.entity && payload.payment.entity.order_id) ||
    (payload && payload.order && payload.order.entity && payload.order.entity.id) ||
    null
  );
}

function resolvePaymentId(payload) {
  return (payload && payload.payment && payload.payment.entity && payload.payment.entity.id) || null;
}

/**
 * Webhook router. `req.body` is a raw Buffer because app.js mounts
 * express.raw({ type: 'application/json' }) on this path before the JSON parser.
 */
function createWebhooksRouter({ repo, config }) {
  const router = express.Router();

  router.post('/razorpay', (req, res) => {
    const signature = req.get('X-Razorpay-Signature');
    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');

    if (!verifyWebhookSignature(rawBody, signature, config.webhookSecret)) {
      console.warn(JSON.stringify({
        level: 'warn',
        event: 'webhook.signature_invalid',
      }));
      return res.status(400).json({
        error: { code: 'INVALID_SIGNATURE', message: 'Webhook signature verification failed' },
      });
    }

    let event;
    try {
      event = JSON.parse(rawBody.toString('utf8'));
    } catch {
      return res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'Webhook body is not valid JSON' },
      });
    }

    // Razorpay sends a unique event id; fall back to a content hash so duplicate
    // deliveries are still deduplicated if the header is ever absent.
    const eventId =
      req.get('X-Razorpay-Event-Id') ||
      crypto.createHash('sha256').update(rawBody).digest('hex');
    const eventType = event.event || 'unknown';

    const isNew = repo.recordWebhookEvent({
      eventId,
      eventType,
      payload: rawBody.toString('utf8'),
    });

    if (!isNew) {
      return res.status(200).json({ received: true, duplicate: true });
    }

    const payload = event.payload || {};
    const orderId = resolveOrderId(payload);

    switch (eventType) {
      case 'payment.captured':
      case 'order.paid': {
        if (orderId && repo.getOrder(orderId)) {
          repo.markPaid(orderId, resolvePaymentId(payload), null);
        } else if (orderId) {
          console.warn(JSON.stringify({
            level: 'warn',
            event: 'webhook.order_not_found',
            order_id: orderId,
            event_type: eventType,
          }));
        }
        break;
      }
      case 'payment.failed': {
        if (orderId) repo.markFailed(orderId);
        break;
      }
      default:
        // Acknowledge and ignore anything we do not handle.
        break;
    }

    console.log(JSON.stringify({
      level: 'info',
      event: 'webhook.received',
      event_id: eventId,
      event_type: eventType,
      order_id: orderId,
    }));

    return res.status(200).json({ received: true });
  });

  return router;
}

module.exports = { createWebhooksRouter };
