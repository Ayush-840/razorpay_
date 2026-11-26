import crypto from 'node:crypto';
import { describe, it, expect } from 'vitest';
import * as signature from '../src/services/signature.js';

const { verifyPaymentSignature, verifyWebhookSignature } = signature;

const KEY_SECRET = 'test_key_secret';
const WEBHOOK_SECRET = 'test_webhook_secret';
const ORDER_ID = 'order_Abc123';
const PAYMENT_ID = 'pay_Xyz789';

function paymentSignature(orderId, paymentId, secret = KEY_SECRET) {
  return crypto.createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex');
}

function webhookSignature(rawBody, secret = WEBHOOK_SECRET) {
  return crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
}

describe('verifyPaymentSignature', () => {
  it('accepts a correctly generated signature', () => {
    const signatureValue = paymentSignature(ORDER_ID, PAYMENT_ID);
    expect(
      verifyPaymentSignature(
        { orderId: ORDER_ID, paymentId: PAYMENT_ID, signature: signatureValue },
        KEY_SECRET
      )
    ).toBe(true);
  });

  it('rejects a tampered order id', () => {
    const signatureValue = paymentSignature(ORDER_ID, PAYMENT_ID);
    expect(
      verifyPaymentSignature(
        { orderId: 'order_Other', paymentId: PAYMENT_ID, signature: signatureValue },
        KEY_SECRET
      )
    ).toBe(false);
  });

  it('rejects a tampered payment id', () => {
    const signatureValue = paymentSignature(ORDER_ID, PAYMENT_ID);
    expect(
      verifyPaymentSignature(
        { orderId: ORDER_ID, paymentId: 'pay_Other', signature: signatureValue },
        KEY_SECRET
      )
    ).toBe(false);
  });

  it('rejects a modified signature', () => {
    const signatureValue = paymentSignature(ORDER_ID, PAYMENT_ID);
    const flipped = (signatureValue[0] === 'a' ? 'b' : 'a') + signatureValue.slice(1);
    expect(
      verifyPaymentSignature(
        { orderId: ORDER_ID, paymentId: PAYMENT_ID, signature: flipped },
        KEY_SECRET
      )
    ).toBe(false);
  });

  it('rejects a signature made with the wrong secret', () => {
    const signatureValue = paymentSignature(ORDER_ID, PAYMENT_ID, 'wrong_secret');
    expect(
      verifyPaymentSignature(
        { orderId: ORDER_ID, paymentId: PAYMENT_ID, signature: signatureValue },
        KEY_SECRET
      )
    ).toBe(false);
  });

  it('returns false for a missing or empty signature without throwing', () => {
    expect(
      verifyPaymentSignature({ orderId: ORDER_ID, paymentId: PAYMENT_ID, signature: '' }, KEY_SECRET)
    ).toBe(false);
    expect(
      verifyPaymentSignature({ orderId: ORDER_ID, paymentId: PAYMENT_ID }, KEY_SECRET)
    ).toBe(false);
  });
});

describe('verifyWebhookSignature', () => {
  const rawBody = Buffer.from(
    JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: PAYMENT_ID } } } })
  );

  it('accepts a valid signature over the raw body', () => {
    const signatureValue = webhookSignature(rawBody);
    expect(verifyWebhookSignature(rawBody, signatureValue, WEBHOOK_SECRET)).toBe(true);
  });

  it('rejects the signature when one byte of the body changes', () => {
    const signatureValue = webhookSignature(rawBody);
    const tampered = Buffer.from(rawBody);
    tampered[tampered.length - 2] = tampered[tampered.length - 2] === 0x7d ? 0x7c : 0x7d;
    expect(verifyWebhookSignature(tampered, signatureValue, WEBHOOK_SECRET)).toBe(false);
  });

  it('rejects a signature made with the wrong secret', () => {
    const signatureValue = webhookSignature(rawBody, 'wrong_secret');
    expect(verifyWebhookSignature(rawBody, signatureValue, WEBHOOK_SECRET)).toBe(false);
  });

  it('returns false for missing or empty inputs without throwing', () => {
    expect(verifyWebhookSignature(rawBody, '', WEBHOOK_SECRET)).toBe(false);
    expect(verifyWebhookSignature(Buffer.from(''), webhookSignature(rawBody), WEBHOOK_SECRET)).toBe(false);
  });
});
