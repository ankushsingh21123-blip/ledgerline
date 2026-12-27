'use strict';

const path = require('node:path');
const express = require('express');
const { applySchema } = require('./schema');
const { toApiError } = require('./errors');
const { asyncHandler } = require('./async-handler');
const accounts = require('./routes/accounts');
const transactions = require('./routes/transactions');
const reports = require('./routes/reports');

function createApp() {
  const app = express();

  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb' }));
  app.use((req, res, next) => {
    res.set('X-Ledgerline-Version', '1.0.0');
    next();
  });

  // The schema is applied on the first non-health request. A fresh database
  // initialises itself, and a cold serverless start stays cheap.
  app.use(
    asyncHandler(async (req, res, next) => {
      if (req.path === '/health') return next();
      await applySchema();
      next();
    }),
  );

  app.get(
    '/health',
    asyncHandler(async (req, res) => {
      const { query } = require('./db');
      try {
        const { rows } = await query('SELECT now() AS time');
        res.json({ status: 'ok', database: 'up', time: rows[0].time });
      } catch (err) {
        res.status(503).json({ status: 'degraded', database: 'down', message: err.message });
      }
    }),
  );

  app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
  });

  app.use('/accounts', accounts);
  app.use('/transactions', transactions);
  app.use('/reports', reports);

  app.use((req, res) => {
    res.status(404).json({
      error: { code: 'not_found', message: `no route for ${req.method} ${req.path}` },
    });
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err && err.type === 'entity.parse.failed') {
      return res
        .status(400)
        .json({ error: { code: 'invalid_json', message: 'request body is not valid JSON' } });
    }
    if (err && err.type === 'entity.too.large') {
      return res
        .status(413)
        .json({ error: { code: 'payload_too_large', message: 'request body is larger than 64kb' } });
    }

    const apiError = toApiError(err);
    if (apiError) {
      const body = { error: { code: apiError.code, message: apiError.message } };
      if (apiError.details !== undefined) body.error.details = apiError.details;
      return res.status(apiError.status).json(body);
    }

    console.error('unhandled error:', err);
    return res
      .status(500)
      .json({ error: { code: 'internal_error', message: 'something went wrong handling the request' } });
  });

  return app;
}

module.exports = { createApp };
