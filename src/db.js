'use strict';

const { Pool, types } = require('pg');

// Postgres hands back int8/bigint as strings to avoid precision loss. Amounts
// here are constrained by the schema to +/- 1e12 minor units, comfortably inside
// Number.MAX_SAFE_INTEGER, so parsing them to numbers keeps the JSON clean.
types.setTypeParser(20, (value) => Number(value));

let pool = null;

function connectionString() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error(
      'DATABASE_URL is not set. Copy .env.example, export DATABASE_URL, or run `docker compose up -d db`.',
    );
  }
  return url;
}

function getPool() {
  if (!pool) {
    pool = new Pool({
      connectionString: connectionString(),
      max: Number(process.env.PGPOOL_MAX || 3),
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 10_000,
    });
    pool.on('error', (err) => {
      console.error('idle postgres client error:', err.message);
    });
  }
  return pool;
}

function query(text, params) {
  return getPool().query(text, params);
}

async function withTransaction(fn) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // the connection is already unusable; nothing left to roll back
    }
    throw err;
  } finally {
    client.release();
  }
}

async function closePool() {
  if (pool) {
    await pool.end();
    pool = null;
  }
}

module.exports = { getPool, query, withTransaction, closePool };
