'use strict';

const { createApp } = require('./app');
const { applySchema } = require('./schema');
const { closePool } = require('./db');

const port = Number(process.env.PORT || 3000);

async function main() {
  await applySchema();
  const app = createApp();
  const server = app.listen(port, () => {
    console.log(`ledgerline listening on http://localhost:${port}`);
  });

  const shutdown = async (signal) => {
    console.log(`${signal} received, closing`);
    server.close(async () => {
      await closePool();
      process.exit(0);
    });
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  console.error('failed to start:', err);
  process.exit(1);
});
