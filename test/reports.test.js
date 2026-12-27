'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const helpers = require('./helpers');

let server;
let api;
let cash;
let bank;
let sales;
let usdCash;
let usdSales;

before(async () => {
  await helpers.resetDatabase();
  server = await helpers.startServer();
  api = helpers.makeClient(server.base);

  const make = async (code, name, type, currency) => {
    const res = await api.post('/accounts', { code, name, type, currency });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body.account;
  };

  cash = await make('CASH-INR', 'Cash on hand', 'asset', 'INR');
  bank = await make('BANK-INR', 'Bank account', 'asset', 'INR');
  sales = await make('SALES-INR', 'Sales', 'income', 'INR');
  usdCash = await make('CASH-USD', 'Cash in dollars', 'asset', 'USD');
  usdSales = await make('SALES-USD', 'Sales in dollars', 'income', 'USD');

  const post = (description, entries) => api.post('/transactions', { description, entries });

  await post('Sale for cash', [
    { account_id: cash.id, amount_minor: 250000 },
    { account_id: sales.id, amount_minor: -250000 },
  ]);
  await post('Bank deposit', [
    { account_id: bank.id, amount_minor: 150000 },
    { account_id: cash.id, amount_minor: -150000 },
  ]);
  await post('Sale for cash, dollars', [
    { account_id: usdCash.id, amount_minor: 4000 },
    { account_id: usdSales.id, amount_minor: -4000 },
  ]);
});

after(async () => {
  await server.close();
});

test('GET /reports/trial-balance sums to zero in every currency', async () => {
  const res = await api.get('/reports/trial-balance');
  assert.equal(res.status, 200);
  assert.equal(res.body.balanced, true);

  const inr = res.body.currencies.find((bucket) => bucket.currency === 'INR');
  const usd = res.body.currencies.find((bucket) => bucket.currency === 'USD');
  assert.ok(inr, 'INR bucket present');
  assert.ok(usd, 'USD bucket present');
  assert.equal(inr.total_minor, 0);
  assert.equal(usd.total_minor, 0);

  const inrAssets = inr.totals_by_type.find((row) => row.type === 'asset');
  const inrIncome = inr.totals_by_type.find((row) => row.type === 'income');
  assert.equal(inrAssets.total_minor, 250000);
  assert.equal(inrIncome.total_minor, -250000);

  const usdAssets = usd.totals_by_type.find((row) => row.type === 'asset');
  assert.equal(usdAssets.total_minor, 4000);
});

test('GET /accounts/:id/statement returns a running balance', async () => {
  const res = await api.get(`/accounts/${cash.id}/statement`);
  assert.equal(res.status, 200);
  assert.equal(res.body.opening_balance_minor, 0);
  assert.equal(res.body.entries.length, 2);
  assert.equal(res.body.entries[0].running_balance_minor, 250000);
  assert.equal(res.body.entries[1].running_balance_minor, 100000);
  assert.equal(res.body.closing_balance_minor, 100000);
});

test('GET /accounts/:id/statement honours the from window', async () => {
  const all = await api.get(`/accounts/${cash.id}/statement`);
  const secondEntryTime = all.body.entries[1].occurred_at;

  const res = await api.get(`/accounts/${cash.id}/statement?from=${encodeURIComponent(secondEntryTime)}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.opening_balance_minor, 250000, 'the earlier entry becomes the opening balance');
  assert.equal(res.body.entries.length, 1);
  assert.equal(res.body.closing_balance_minor, 100000);
});

test('query endpoints ignore extra parameters added by a proxy or host', async () => {
  const res = await api.get(`/accounts/${cash.id}/statement?path=/accounts/${cash.id}/statement&x-vercel-id=abc`);
  assert.equal(res.status, 200);
  assert.equal(res.body.closing_balance_minor, 100000);

  const list = await api.get('/accounts?path=/accounts&limit=10');
  assert.equal(list.status, 200);
});

test('GET /accounts/:id/statement returns 404 for an unknown account', async () => {
  const res = await api.get('/accounts/00000000-0000-4000-8000-000000000000/statement');
  assert.equal(res.status, 404);
});
