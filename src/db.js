'use strict';

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS orders (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  razorpay_order_id   TEXT    NOT NULL UNIQUE,
  amount              INTEGER NOT NULL,
  currency            TEXT    NOT NULL DEFAULT 'INR',
  receipt             TEXT    NOT NULL,
  status              TEXT    NOT NULL DEFAULT 'created',
  razorpay_payment_id TEXT,
  razorpay_signature  TEXT,
  created_at          TEXT    NOT NULL,
  updated_at          TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS webhook_events (
  event_id   TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  payload    TEXT NOT NULL,
  received_at TEXT NOT NULL
);
`;

/**
 * Open (and initialise) the SQLite database. Pass ':memory:' in tests.
 */
function createDatabase(filename) {
  if (filename !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(filename)), { recursive: true });
  }

  const db = new Database(filename);
  db.pragma('journal_mode = WAL');
  db.exec(SCHEMA);
  return db;
}

module.exports = { createDatabase };
