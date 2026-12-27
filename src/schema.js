'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { getPool } = require('./db');

const SCHEMA_FILE = path.join(__dirname, '..', 'db', 'schema.sql');
// Arbitrary constant. Serialises schema application across concurrent cold
// starts so two instances cannot race on CREATE TYPE / CREATE TABLE.
const LOCK_KEY = 918_273_645;

let applied = null;

function applySchema() {
  if (!applied) {
    applied = (async () => {
      const sql = fs.readFileSync(SCHEMA_FILE, 'utf8');
      const client = await getPool().connect();
      try {
        await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
        await client.query(sql);
      } finally {
        try {
          await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]);
        } catch {
          // connection died mid-lock; the session ends and the lock goes with it
        }
        client.release();
      }
    })().catch((err) => {
      applied = null;
      throw err;
    });
  }
  return applied;
}

module.exports = { applySchema };
