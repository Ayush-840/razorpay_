'use strict';

require('dotenv').config();
const { z } = require('zod');

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  RAZORPAY_KEY_ID: z.string().min(1, 'RAZORPAY_KEY_ID is required'),
  RAZORPAY_KEY_SECRET: z.string().min(1, 'RAZORPAY_KEY_SECRET is required'),
  RAZORPAY_WEBHOOK_SECRET: z.string().min(1, 'RAZORPAY_WEBHOOK_SECRET is required'),
  DATABASE_PATH: z.string().min(1).default('./data.db'),
  CALLBACK_REDIRECT_URL: z.string().url().optional().or(z.literal('')),
});

/**
 * Load and validate configuration from the environment.
 * Throws a readable error so server.js can exit with a clear message.
 */
function loadConfig(env = process.env) {
  const parsed = envSchema.safeParse(env);

  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration -> ${details}`);
  }

  return {
    port: parsed.data.PORT,
    keyId: parsed.data.RAZORPAY_KEY_ID,
    keySecret: parsed.data.RAZORPAY_KEY_SECRET,
    webhookSecret: parsed.data.RAZORPAY_WEBHOOK_SECRET,
    databasePath: parsed.data.DATABASE_PATH,
    callbackRedirectUrl: parsed.data.CALLBACK_REDIRECT_URL || null,
  };
}

module.exports = { loadConfig };
