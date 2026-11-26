'use strict';

const express = require('express');
const { z } = require('zod');
const { AppError, asyncHandler, parseOrThrow } = require('../middleware/errorHandler');
const { verifyPaymentSignature } = require('../services/signature');

const verifySchema = z.object({
  razorpay_order_id: z.string().min(1),
  razorpay_payment_id: z.string().min(1),
  razorpay_signature: z.string().min(1),
});

function redirectWithStatus(baseUrl, status) {
  const url = new URL(baseUrl);
  url.searchParams.set('status', status);
  return url.toString();
}

/**
 * Shared verification for the JSON route and the form-encoded Checkout callback.
 * Returns { order, paymentId } on success, throws AppError otherwise.
 */
function verify({ repo, config }, body) {
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } =
    parseOrThrow(verifySchema, body);

  const order = repo.getOrder(razorpay_order_id);
  if (!order) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
  }

  const valid = verifyPaymentSignature(
    {
      orderId: razorpay_order_id,
      paymentId: razorpay_payment_id,
      signature: razorpay_signature,
    },
    config.keySecret
  );

  if (!valid) {
    console.warn(JSON.stringify({
      level: 'warn',
      event: 'payment.signature_invalid',
      order_id: razorpay_order_id,
    }));
    throw new AppError(400, 'INVALID_SIGNATURE', 'Payment signature verification failed');
  }

  // Already paid with this payment id: acknowledgement only, no state change.
  if (order.status === 'paid' && order.payment_id === razorpay_payment_id) {
    return { order, paymentId: razorpay_payment_id, duplicate: true };
  }

  repo.markPaid(razorpay_order_id, razorpay_payment_id, razorpay_signature);

  console.log(JSON.stringify({
    level: 'info',
    event: 'payment.verified',
    order_id: razorpay_order_id,
    payment_id: razorpay_payment_id,
  }));

  return { order: repo.getOrder(razorpay_order_id), paymentId: razorpay_payment_id };
}

function createPaymentsRouter({ repo, config }) {
  const router = express.Router();

  router.post(
    '/verify',
    asyncHandler(async (req, res) => {
      const { order } = verify({ repo, config }, req.body);
      res.json({ verified: true, order_id: order.order_id, status: order.status });
    })
  );

  // Razorpay Checkout redirect mode posts these fields as form data.
  router.post(
    '/callback',
    express.urlencoded({ extended: false }),
    asyncHandler(async (req, res) => {
      const wantsRedirect = Boolean(config.callbackRedirectUrl);

      try {
        verify({ repo, config }, req.body);
        if (wantsRedirect) {
          return res.redirect(302, redirectWithStatus(config.callbackRedirectUrl, 'success'));
        }
        return res.json({ verified: true, status: 'success' });
      } catch (err) {
        if (wantsRedirect && err instanceof AppError) {
          return res.redirect(302, redirectWithStatus(config.callbackRedirectUrl, 'failed'));
        }
        throw err;
      }
    })
  );

  return router;
}

module.exports = { createPaymentsRouter };
