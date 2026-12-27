'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const helpers = require('./helpers');

let server;
let api;

before(async () => {
  await helpers.resetDatabase();
  server = await helpers.startServer();
  api = helpers.makeClient(server.base);
});

after(async () => {
  await server.close();
});

test('GET /health reports the database as up', async () => {
  const res = await api.get('/health');
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'ok');
  assert.equal(res.body.database, 'up');
});

test('POST /accounts creates an asset account that cannot go negative', async () => {
  const res = await api.post('/accounts', {
    code: 'CASH-INR',
    name: 'Cash on hand',
    type: 'asset',
    currency: 'INR',
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.account.code, 'CASH-INR');
  assert.equal(res.body.account.type, 'asset');
  assert.equal(res.body.account.allow_negative, false);
  assert.equal(res.body.account.balance_minor, 0);
  assert.equal(res.body.account.posting_count, 0);
});

test('liability and income accounts allow a negative signed balance by default', async () => {
  const liability = await api.post('/accounts', {
    code: 'LOAN-INR',
    name: 'Loan payable',
    type: 'liability',
    currency: 'INR',
  });
  assert.equal(liability.status, 201);
  assert.equal(liability.body.account.allow_negative, true);

  const income = await api.post('/accounts', {
    code: 'SALES-INR',
    name: 'Sales',
    type: 'income',
    currency: 'INR',
  });
  assert.equal(income.status, 201);
  assert.equal(income.body.account.allow_negative, true);
});

test('allow_negative can be set explicitly', async () => {
  const res = await api.post('/accounts', {
    code: 'PETTY-INR',
    name: 'Petty cash',
    type: 'asset',
    currency: 'INR',
    allow_negative: true,
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.account.allow_negative, true);
});

test('POST /accounts rejects a malformed code with a field-level error', async () => {
  const res = await api.post('/accounts', {
    code: 'cash inr',
    name: 'Cash on hand',
    type: 'asset',
    currency: 'INR',
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'invalid_request');
  assert.equal(res.body.error.details[0].path, 'code');
});

test('POST /accounts rejects an unknown field', async () => {
  const res = await api.post('/accounts', {
    code: 'EXTRA-INR',
    name: 'Extra field',
    type: 'asset',
    currency: 'INR',
    balance: 500,
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'invalid_request');
});

test('POST /accounts rejects a bad currency and a bad type', async () => {
  const badCurrency = await api.post('/accounts', {
    code: 'BAD-CCY',
    name: 'Bad currency',
    type: 'asset',
    currency: 'RUPEE',
  });
  assert.equal(badCurrency.status, 400);
  assert.equal(badCurrency.body.error.details[0].path, 'currency');

  const badType = await api.post('/accounts', {
    code: 'BAD-TYPE',
    name: 'Bad type',
    type: 'cash',
    currency: 'INR',
  });
  assert.equal(badType.status, 400);
  assert.equal(badType.body.error.details[0].path, 'type');
});

test('POST /accounts returns 409 for a duplicate code', async () => {
  const res = await api.post('/accounts', {
    code: 'CASH-INR',
    name: 'Duplicate cash',
    type: 'asset',
    currency: 'INR',
  });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'conflict');
});

test('GET /accounts lists accounts with balances and filters by type', async () => {
  const all = await api.get('/accounts');
  assert.equal(all.status, 200);
  assert.equal(all.body.count, 4);
  const codes = all.body.accounts.map((account) => account.code);
  assert.deepEqual(codes, ['CASH-INR', 'LOAN-INR', 'PETTY-INR', 'SALES-INR']);

  const assets = await api.get('/accounts?type=asset');
  assert.equal(assets.status, 200);
  assert.deepEqual(
    assets.body.accounts.map((account) => account.code),
    ['CASH-INR', 'PETTY-INR'],
  );
});

test('GET /accounts/:id returns the account and its recent postings', async () => {
  const list = await api.get('/accounts?type=asset');
  const id = list.body.accounts[0].id;

  const res = await api.get(`/accounts/${id}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.account.id, id);
  assert.deepEqual(res.body.recent_postings, []);
});

test('GET /accounts/:id returns 404 for an unknown account and 400 for a malformed id', async () => {
  const missing = await api.get('/accounts/00000000-0000-4000-8000-000000000000');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.code, 'not_found');

  const malformed = await api.get('/accounts/not-a-uuid');
  assert.equal(malformed.status, 400);
  assert.equal(malformed.body.error.code, 'invalid_request');
});

test('unknown routes return a JSON 404', async () => {
  const res = await api.get('/nope');
  assert.equal(res.status, 404);
  assert.equal(res.body.error.code, 'not_found');
});
