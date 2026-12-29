'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');

// Resets are destructive. Never fall back to the application's database.
const testUrl = process.env.TEST_DATABASE_URL;
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
  throw new Error('Set TEST_DATABASE_URL to a disposable database ending in _test');
}
process.env.DATABASE_URL = testUrl;

const SCHEMA = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');

async function resetDatabase() {
  const client = new Client({ connectionString: process.env.TEST_DATABASE_URL });
  await client.connect();
  try {
    const { rows: [db] } = await client.query('SELECT current_database() AS name');
    if (!db.name.endsWith('_test')) throw new Error('Cannot reset a non-test database');
    await client.query('DROP SCHEMA IF EXISTS public CASCADE');
    await client.query('CREATE SCHEMA public');
    await client.query(SCHEMA);
  } finally {
    await client.end();
  }
}

async function startServer() {
  const { createApp } = require('../src/app');
  const { closePool } = require('../src/db');
  const app = createApp();
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  return {
    base: `http://127.0.0.1:${port}`,
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
      await closePool();
    },
  };
}

function makeClient(base) {
  async function request(method, route, { body, headers } = {}) {
    const response = await fetch(base + route, {
      method,
      headers: { 'content-type': 'application/json', ...(headers || {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: response.status, body: json, headers: response.headers, text };
  }

  return {
    get: (route, options) => request('GET', route, options),
    post: (route, body, options) => request('POST', route, { ...options, body }),
  };
}

async function directClient() {
  const client = new Client({ connectionString: process.env.TEST_DATABASE_URL });
  await client.connect();
  return client;
}

module.exports = { resetDatabase, startServer, makeClient, directClient };
