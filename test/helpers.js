'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');

// The tests run against a real Postgres. TEST_DATABASE_URL wins; DATABASE_URL
// is the fallback so a single exported URL is enough to run everything.
if (!process.env.TEST_DATABASE_URL && process.env.DATABASE_URL) {
  process.env.TEST_DATABASE_URL = process.env.DATABASE_URL;
}
if (!process.env.DATABASE_URL && process.env.TEST_DATABASE_URL) {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
}
if (!process.env.DATABASE_URL) {
  throw new Error(
    'Set TEST_DATABASE_URL (or DATABASE_URL) before running the tests. `docker compose up -d db` then export the URL from .env.example.',
  );
}

const SCHEMA = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');

async function resetDatabase() {
  const client = new Client({ connectionString: process.env.TEST_DATABASE_URL });
  await client.connect();
  await client.query('DROP SCHEMA IF EXISTS public CASCADE');
  await client.query('CREATE SCHEMA public');
  await client.query(SCHEMA);
  await client.end();
}

async function startServer() {
  const { createApp } = require('../src/app');
  const { closePool } = require('../src/db');
  const app = createApp();
  const server = app.listen(0);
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
