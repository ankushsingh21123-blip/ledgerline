'use strict';

// Drops and recreates the public schema of DATABASE_URL, then applies
// db/schema.sql. Useful in development; never point it at data you want.
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is not set');
    process.exit(1);
  }
  if (process.env.ALLOW_DB_RESET !== 'yes') {
    console.error('Refusing to drop the schema. Re-run with ALLOW_DB_RESET=yes to confirm.');
    process.exit(1);
  }

  const client = new Client({ connectionString: url });
  await client.connect();
  await client.query('DROP SCHEMA IF EXISTS public CASCADE');
  await client.query('CREATE SCHEMA public');
  await client.query(fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8'));
  await client.end();
  console.log('schema reset and applied');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
