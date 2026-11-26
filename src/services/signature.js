'use strict';

const crypto = require('crypto');

/**
 * Constant-time comparison of two hex signature strings.
 * Length is compared first because timingSafeEqual throws on mismatched lengths.
 */
function safeEqualHex(a, b) {
  const ab = Buffer.from(a || '', 'utf8');
  const bb = Buffer.from(b || '', 'utf8');
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

/**
 * Razorpay payment signature: HMAC-SHA256("order_id|payment_id", key_secret).
 */
function verifyPaymentSignature({ orderId, paymentId, signature }, keySecret) {
  if (!orderId || !paymentId || !signature) return false;

  const expected = crypto
    .createHmac('sha256', keySecret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');

  return safeEqualHex(expected, signature);
}

/**
 * Razorpay webhook signature: HMAC-SHA256(raw request body bytes, webhook_secret).
 * Always pass the raw Buffer, never a re-stringified parsed body.
 */
function verifyWebhookSignature(rawBody, signature, webhookSecret) {
  if (!rawBody || !rawBody.length || !signature) return false;

  const expected = crypto
    .createHmac('sha256', webhookSecret)
    .update(rawBody)
    .digest('hex');

  return safeEqualHex(expected, signature);
}

module.exports = {
  safeEqualHex,
  verifyPaymentSignature,
  verifyWebhookSignature,
};
