'use strict';

/**
 * Data access for orders and webhook events. Kept as a small repository so the
 * routes never touch SQL directly and tests can use an in-memory database.
 */
function createOrderRepo(db) {
  const insertOrderStmt = db.prepare(`
    INSERT INTO orders
      (razorpay_order_id, amount, currency, receipt, status, created_at, updated_at)
    VALUES
      (@orderId, @amount, @currency, @receipt, 'created', @now, @now)
  `);

  const getOrderStmt = db.prepare('SELECT * FROM orders WHERE razorpay_order_id = ?');

  // COALESCE keeps values already recorded by /api/payments/verify when a
  // webhook arrives without them (order.paid carries no payment signature).
  const markPaidStmt = db.prepare(`
    UPDATE orders
       SET status = 'paid',
           razorpay_payment_id = COALESCE(@paymentId, razorpay_payment_id),
           razorpay_signature = COALESCE(@signature, razorpay_signature),
           updated_at = @now
     WHERE razorpay_order_id = @orderId
  `);

  // Never downgrade a paid order to failed, even if an older event arrives late.
  const markFailedStmt = db.prepare(`
    UPDATE orders
       SET status = 'failed',
           updated_at = @now
     WHERE razorpay_order_id = @orderId AND status != 'paid'
  `);

  const insertEventStmt = db.prepare(`
    INSERT OR IGNORE INTO webhook_events (event_id, event_type, payload, received_at)
    VALUES (@eventId, @eventType, @payload, @now)
  `);

  function mapOrder(row) {
    if (!row) return null;
    return {
      id: row.id,
      order_id: row.razorpay_order_id,
      amount: row.amount,
      currency: row.currency,
      receipt: row.receipt,
      status: row.status,
      payment_id: row.razorpay_payment_id,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  return {
    insertOrder({ orderId, amount, currency, receipt }) {
      insertOrderStmt.run({
        orderId,
        amount,
        currency,
        receipt,
        now: new Date().toISOString(),
      });
      return this.getOrder(orderId);
    },

    getOrder(orderId) {
      return mapOrder(getOrderStmt.get(orderId));
    },

    markPaid(orderId, paymentId, signature) {
      const info = markPaidStmt.run({
        orderId,
        paymentId: paymentId || null,
        signature: signature || null,
        now: new Date().toISOString(),
      });
      return info.changes > 0;
    },

    markFailed(orderId) {
      const info = markFailedStmt.run({
        orderId,
        now: new Date().toISOString(),
      });
      return info.changes > 0;
    },

    /** Returns true when the event is new, false when it was already stored. */
    recordWebhookEvent({ eventId, eventType, payload }) {
      const info = insertEventStmt.run({
        eventId,
        eventType,
        payload,
        now: new Date().toISOString(),
      });
      return info.changes > 0;
    },
  };
}

module.exports = { createOrderRepo };
