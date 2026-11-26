'use strict';

const { loadConfig } = require('./config');
const { createDatabase } = require('./db');
const { createOrderRepo } = require('./services/orderRepo');
const { createRazorpayClient } = require('./razorpay');
const { createApp } = require('./app');

let config;
try {
  config = loadConfig();
} catch (err) {
  console.error(`[config] ${err.message}`);
  console.error(
    '[config] Set these variables in .env locally, or in your hosting provider\'s environment settings (e.g. Render -> Environment). See .env.example.'
  );
  process.exit(1);
}

const db = createDatabase(config.databasePath);
const repo = createOrderRepo(db);
const razorpay = createRazorpayClient(config);
const app = createApp({ repo, razorpay, config });

const server = app.listen(config.port, () => {
  console.log(JSON.stringify({
    level: 'info',
    event: 'server.started',
    port: config.port,
  }));
});

function shutdown(signal) {
  console.log(JSON.stringify({ level: 'info', event: 'server.stopping', signal }));
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
