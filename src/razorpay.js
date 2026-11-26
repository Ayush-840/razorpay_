'use strict';

const Razorpay = require('razorpay');

function createRazorpayClient(config) {
  return new Razorpay({
    key_id: config.keyId,
    key_secret: config.keySecret,
  });
}

module.exports = { createRazorpayClient };
