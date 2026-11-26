'use strict';

const crypto = require('crypto');
const express = require('express');
const { z } = require('zod');
const { AppError, asyncHandler, parseOrThrow } = require('../middleware/errorHandler');

// Client sends the amount in rupees (max two decimals); the server owns the
// conversion to paise and never trusts an amount supplied later by Razorpay.
const createOrderSchema = z.object({
  amount: z
    .number({ invalid_type_error: 'amount must be a number in rupees' })
    .positive('amount must be positive')
    .max(10_000_000, 'amount is too large')
    .refine((value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6, {
      message: 'amount may have at most 2 decimal places',
    }),
  currency: z.string().trim().length(3).default('INR'),
  notes: z.record(z.string().max(200)).optional(),
});

function generateReceipt() {
  const suffix = crypto.randomBytes(4).toString('hex');
  return `rcpt_${Date.now().toString(36)}${suffix}`.slice(0, 40);
}

function createOrdersRouter({ repo, razorpay, config }) {
  const router = express.Router();

  router.post(
    '/',
    asyncHandler(async (req, res) => {
      const { amount, currency, notes } = parseOrThrow(createOrderSchema, req.body);
      const amountInPaise = Math.round(amount * 100);
      const receipt = generateReceipt();

      let razorpayOrder;
      try {
        razorpayOrder = await razorpay.orders.create({
          amount: amountInPaise,
          currency: currency.toUpperCase(),
          receipt,
          notes: notes || {},
        });
      } catch (err) {
        // Do not echo SDK internals (which may include request details) to callers.
        console.error(JSON.stringify({
          level: 'error',
          event: 'razorpay_order_create_failed',
          message: err && err.message,
        }));
        throw new AppError(502, 'PAYMENT_PROVIDER_ERROR', 'Razorpay could not create the order');
      }

      const order = repo.insertOrder({
        orderId: razorpayOrder.id,
        amount: razorpayOrder.amount,
        currency: razorpayOrder.currency || currency.toUpperCase(),
        receipt,
      });

      console.log(JSON.stringify({
        level: 'info',
        event: 'order.created',
        order_id: order.order_id,
        amount: order.amount,
        currency: order.currency,
      }));

      res.status(201).json({
        order_id: order.order_id,
        amount: order.amount,
        currency: order.currency,
        key_id: config.keyId,
        status: order.status,
      });
    })
  );

  router.get('/:id', (req, res) => {
    const order = repo.getOrder(req.params.id);
    if (!order) {
      throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
    }
    res.json(order);
  });

  return router;
}

module.exports = { createOrdersRouter };
