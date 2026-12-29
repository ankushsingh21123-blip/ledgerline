'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const helpers = require('./helpers');

let server;
let api;
let cash;
let bank;
let sales;
let usd;

async function createAccount(code, name, type, currency) {
  const res = await api.post('/accounts', { code, name, type, currency });
  assert.equal(res.status, 201, `creating ${code} failed: ${JSON.stringify(res.body)}`);
  return res.body.account;
}

before(async () => {
  await helpers.resetDatabase();
  server = await helpers.startServer();
  api = helpers.makeClient(server.base);
  cash = await createAccount('CASH-INR', 'Cash on hand', 'asset', 'INR');
  bank = await createAccount('BANK-INR', 'Bank account', 'asset', 'INR');
  sales = await createAccount('SALES-INR', 'Sales', 'income', 'INR');
  usd = await createAccount('CASH-USD', 'Cash in dollars', 'asset', 'USD');
});

after(async () => {
  await server.close();
});

test('POST /transactions posts a balanced transaction and moves both balances', async () => {
  const res = await api.post('/transactions', {
    description: 'Cash sale of 100.00',
    entries: [
      { account_id: cash.id, amount_minor: 10000 },
      { account_id: sales.id, amount_minor: -10000 },
    ],
  });

  assert.equal(res.status, 201);
  assert.equal(res.body.transaction.postings.length, 2);
  assert.equal(res.body.transaction.postings[0].account_code, 'CASH-INR');
  assert.equal(res.body.transaction.postings[0].amount_minor, 10000);
  assert.equal(res.body.transaction.postings[1].amount_minor, -10000);

  const cashAccount = await api.get(`/accounts/${cash.id}`);
  assert.equal(cashAccount.body.account.balance_minor, 10000);
  assert.equal(cashAccount.body.account.posting_count, 1);

  const salesAccount = await api.get(`/accounts/${sales.id}`);
  assert.equal(salesAccount.body.account.balance_minor, -10000);
});

test('POST /transactions rejects entries that do not sum to zero', async () => {
  const res = await api.post('/transactions', {
    description: 'Lopsided',
    entries: [
      { account_id: cash.id, amount_minor: 500 },
      { account_id: sales.id, amount_minor: -400 },
    ],
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'invalid_request');
  assert.match(res.body.error.details[0].message, /sum to zero/);
});

test('POST /transactions rejects a transaction with one entry or a repeated account', async () => {
  const single = await api.post('/transactions', {
    description: 'Only one leg',
    entries: [{ account_id: cash.id, amount_minor: 0 }],
  });
  assert.equal(single.status, 400);

  const repeated = await api.post('/transactions', {
    description: 'Same account twice',
    entries: [
      { account_id: cash.id, amount_minor: 100 },
      { account_id: cash.id, amount_minor: -100 },
    ],
  });
  assert.equal(repeated.status, 400);
  assert.match(repeated.body.error.details[0].message, /more than once/);
});

test('POST /transactions refuses to overdraw an account that cannot go negative', async () => {
  const res = await api.post('/transactions', {
    description: 'Overdraft attempt',
    entries: [
      { account_id: bank.id, amount_minor: 500000 },
      { account_id: cash.id, amount_minor: -500000 },
    ],
  });
  assert.equal(res.status, 422);
  assert.equal(res.body.error.code, 'insufficient_funds');
  assert.equal(res.body.error.details.account_code, 'CASH-INR');
  assert.equal(res.body.error.details.resulting_balance_minor, -490000);
});

test('POST /transactions returns 404 when an account does not exist', async () => {
  const res = await api.post('/transactions', {
    description: 'Ghost account',
    entries: [
      { account_id: cash.id, amount_minor: 100 },
      { account_id: '00000000-0000-4000-8000-000000000000', amount_minor: -100 },
    ],
  });
  assert.equal(res.status, 404);
  assert.equal(res.body.error.code, 'not_found');
  assert.equal(res.body.error.details.missing_account_ids.length, 1);
});

test('POST /transactions rejects a transaction that mixes currencies', async () => {
  const res = await api.post('/transactions', {
    description: 'Mixed currency',
    entries: [
      { account_id: cash.id, amount_minor: 100 },
      { account_id: usd.id, amount_minor: -100 },
    ],
  });
  assert.equal(res.status, 422);
  assert.equal(res.body.error.code, 'currency_mismatch');
});

test('POST /transactions is idempotent on the Idempotency-Key header', async () => {
  const payload = {
    description: 'Transfer to bank',
    entries: [
      { account_id: bank.id, amount_minor: 2500 },
      { account_id: cash.id, amount_minor: -2500 },
    ],
  };

  const first = await api.post('/transactions', payload, { headers: { 'Idempotency-Key': 'transfer-1' } });
  assert.equal(first.status, 201);

  const second = await api.post('/transactions', payload, { headers: { 'Idempotency-Key': 'transfer-1' } });
  assert.equal(second.status, 200);
  assert.equal(second.headers.get('idempotent-replay'), 'true');
  assert.equal(second.body.transaction.id, first.body.transaction.id);

  const cashAccount = await api.get(`/accounts/${cash.id}`);
  assert.equal(cashAccount.body.account.balance_minor, 7500, 'the replay must not move money again');
});

test('a body-level reference also makes a transaction idempotent', async () => {
  const payload = {
    description: 'Reference based post',
    reference: 'ref-42',
    entries: [
      { account_id: bank.id, amount_minor: 100 },
      { account_id: sales.id, amount_minor: -100 },
    ],
  };
  const first = await api.post('/transactions', payload);
  const second = await api.post('/transactions', payload);
  assert.equal(first.status, 201);
  assert.equal(second.status, 200);
  assert.equal(second.body.transaction.id, first.body.transaction.id);
});

test('GET /transactions lists newest first and filters by account', async () => {
  const all = await api.get('/transactions');
  assert.equal(all.status, 200);
  assert.ok(all.body.count >= 3);

  const forCash = await api.get(`/transactions?account_id=${cash.id}`);
  assert.equal(forCash.status, 200);
  for (const transaction of forCash.body.transactions) {
    const codes = transaction.postings.map((posting) => posting.account_code);
    assert.ok(codes.includes('CASH-INR'));
  }

  const limited = await api.get('/transactions?limit=1');
  assert.equal(limited.body.count, 1);
});

test('GET /transactions/:id returns one transaction, 404 when missing', async () => {
  const list = await api.get('/transactions?limit=1');
  const id = list.body.transactions[0].id;

  const res = await api.get(`/transactions/${id}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.transaction.id, id);
  assert.equal(res.body.transaction.postings.length, 2);

  const missing = await api.get('/transactions/00000000-0000-4000-8000-000000000000');
  assert.equal(missing.status, 404);
});

test('POST /transactions/:id/reverse writes the opposite postings and links both ways', async () => {
  const original = await api.post('/transactions', {
    description: 'To be reversed',
    entries: [
      { account_id: cash.id, amount_minor: 1000 },
      { account_id: sales.id, amount_minor: -1000 },
    ],
  });
  assert.equal(original.status, 201);

  const before = await api.get(`/accounts/${cash.id}`);
  const reversal = await api.post(`/transactions/${original.body.transaction.id}/reverse`);
  assert.equal(reversal.status, 201);
  assert.equal(reversal.body.transaction.reverses, original.body.transaction.id);
  assert.equal(reversal.body.transaction.postings[0].amount_minor, -1000);

  const after = await api.get(`/accounts/${cash.id}`);
  assert.equal(after.body.account.balance_minor, before.body.account.balance_minor - 1000);

  const reread = await api.get(`/transactions/${original.body.transaction.id}`);
  assert.equal(reread.body.transaction.reversed_by, reversal.body.transaction.id);

  const twice = await api.post(`/transactions/${original.body.transaction.id}/reverse`);
  assert.equal(twice.status, 409);
  assert.equal(twice.body.error.code, 'already_reversed');

  const reversalOfReversal = await api.post(`/transactions/${reversal.body.transaction.id}/reverse`);
  assert.equal(reversalOfReversal.status, 409);
  assert.equal(reversalOfReversal.body.error.code, 'cannot_reverse_reversal');
});

test('concurrent transfers cannot overdraw the same account', async () => {
  const source = await createAccount('CONC-INR', 'Concurrency source', 'asset', 'INR');
  const sink = await createAccount('CONC-SINK', 'Concurrency sink', 'asset', 'INR');

  await api.post('/transactions', {
    description: 'Fund the concurrency account',
    entries: [
      { account_id: source.id, amount_minor: 50000 },
      { account_id: sales.id, amount_minor: -50000 },
    ],
  });

  const attempts = await Promise.all(
    Array.from({ length: 5 }, (_, index) =>
      api.post('/transactions', {
        description: `Concurrent transfer ${index + 1}`,
        entries: [
          { account_id: sink.id, amount_minor: 20000 },
          { account_id: source.id, amount_minor: -20000 },
        ],
      }),
    ),
  );

  const created = attempts.filter((attempt) => attempt.status === 201).length;
  const rejected = attempts.filter((attempt) => attempt.status === 422).length;
  assert.equal(created, 2, 'only two transfers of 200.00 fit inside a 500.00 balance');
  assert.equal(rejected, 3);

  const account = await api.get(`/accounts/${source.id}`);
  assert.equal(account.body.account.balance_minor, 10000);
});

test('the database itself refuses an unbalanced transaction written directly', async () => {
  const client = await helpers.directClient();
  try {
    // A transaction with no legs at all is not a transaction.
    await assert.rejects(
      client.query("INSERT INTO transactions (description) VALUES ('no legs')"),
      (err) => err.code === '23000' && /at least two legs/.test(err.message),
    );

    // Postings that do not sum to zero cannot be committed, even when the API
    // is bypassed entirely.
    await assert.rejects(
      (async () => {
        await client.query('BEGIN');
        const { rows } = await client.query(
          "INSERT INTO transactions (description) VALUES ('written around the API') RETURNING id",
        );
        await client.query(
          'INSERT INTO postings (transaction_id, account_id, amount_minor) VALUES ($1, $2, $3), ($1, $4, $5)',
          [rows[0].id, cash.id, 500, sales.id, -400],
        );
        await client.query('COMMIT');
      })(),
      (err) => err.code === '23000' && /does not balance/.test(err.message),
    );
  } finally {
    await client.end();
  }
});

test('the database refuses edits and deletes on posted ledger rows', async () => {
  const client = await helpers.directClient();
  try {
    await assert.rejects(
      client.query('UPDATE postings SET amount_minor = amount_minor * 2'),
      (err) => err.code === '23001',
    );
    await assert.rejects(
      client.query('DELETE FROM transactions'),
      (err) => err.code === '23001',
    );
    await assert.rejects(
      client.query("UPDATE transactions SET description = 'rewritten'"),
      (err) => err.code === '23001',
    );
  } finally {
    await client.end();
  }
});

test('spent funds cannot be reversed until restored and failed reversals leave no link', async () => {
  const source = await createAccount('REV-SOURCE', 'Reversal source', 'asset', 'INR');
  const movement = (amount) => api.post('/transactions', {
    description: 'Move test funds',
    entries: [
      { account_id: source.id, amount_minor: amount },
      { account_id: sales.id, amount_minor: -amount },
    ],
  });
  const deposit = await movement(400);
  const path = '/transactions/' + deposit.body.transaction.id;
  assert.equal((await movement(-350)).status, 201);
  const rejected = await api.post(path + '/reverse');
  assert.equal(rejected.status, 422);
  assert.equal(rejected.body.error.code, 'insufficient_funds');
  assert.equal((await api.get(path)).body.transaction.reversed_by, null);
  const read = await api.get('/accounts/' + source.id);
  assert.equal(read.body.account.balance_minor, 50);
  assert.equal(read.body.account.posting_count, 2);
  await movement(350);
  assert.equal((await api.post(path + '/reverse')).status, 201);
  assert.equal((await api.get('/accounts/' + source.id)).body.account.balance_minor, 0);
});

test('a reversal and a transfer competing for the same funds cannot both commit', async () => {
  const source = await createAccount('REV-RACE', 'Race source', 'asset', 'INR');
  const deposit = await api.post('/transactions', {
    description: 'Fund test account',
    entries: [
      { account_id: source.id, amount_minor: 500 },
      { account_id: sales.id, amount_minor: -500 },
    ],
  });
  const results = await Promise.all([
    api.post('/transactions/' + deposit.body.transaction.id + '/reverse'),
    api.post('/transactions', {
      description: 'Spend test funds',
      entries: [
        { account_id: bank.id, amount_minor: 500 },
        { account_id: source.id, amount_minor: -500 },
      ],
    }),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 422]);
  assert.equal((await api.get('/accounts/' + source.id)).body.account.balance_minor, 0);
});

test('concurrent retries at the balance limit make one debit and replay one receipt', async () => {
  const source = await createAccount('REPLAY-CASH', 'Replay cash', 'asset', 'INR');
  await api.post('/transactions', {
    description: 'Fund test account',
    entries: [
      { account_id: source.id, amount_minor: 200 },
      { account_id: sales.id, amount_minor: -200 },
    ],
  });
  const payload = {
    reference: 'same-transfer',
    description: 'Spend test funds',
    entries: [
      { account_id: bank.id, amount_minor: 200 },
      { account_id: source.id, amount_minor: -200 },
    ],
  };
  const attempts = await Promise.all(Array.from({ length: 6 }, () => api.post('/transactions', payload)));
  assert.deepEqual(attempts.map((r) => r.status).sort(), [200, 200, 200, 200, 200, 201]);
  assert.equal(new Set(attempts.map((r) => r.body.transaction.id)).size, 1);
  const changed = await api.post('/transactions', { ...payload, description: 'Different transfer' });
  assert.equal(changed.status, 409);
  assert.equal(changed.body.error.code, 'idempotency_conflict');
  assert.equal((await api.get('/accounts/' + source.id)).body.account.posting_count, 2);
});

test('UUID case cannot bypass the balance or repeated-account checks', async () => {
  const account = await createAccount('CASE-CASH', 'Case cash', 'asset', 'INR');
  const payload = {
    description: 'Mixed UUID case',
    entries: [
      { account_id: account.id.toUpperCase(), amount_minor: -500 },
      { account_id: sales.id, amount_minor: 500 },
    ],
  };
  assert.equal((await api.post('/transactions', payload)).status, 422);
  payload.entries[1].account_id = account.id;
  assert.equal((await api.post('/transactions', payload)).status, 400);
});

test('replays compare the instant and postings independently of order', async () => {
  const data = {
    reference: 'instant-test',
    description: 'Test instant',
    occurred_at: '2026-01-01T00:00:00Z',
    entries: [
      { account_id: bank.id, amount_minor: 300 },
      { account_id: sales.id, amount_minor: -300 },
    ],
  };
  const send = () => api.post('/transactions', data);
  assert.equal((await send()).status, 201);
  data.entries.reverse();
  data.occurred_at = '2026-01-01T05:30:00+05:30';
  assert.equal((await send()).status, 200);
  data.occurred_at = '2026-01-01T05:31:00+05:30';
  assert.equal((await send()).status, 409);
  delete data.occurred_at;
  data.entries.forEach((e) => { e.amount_minor *= 2; });
  assert.equal((await send()).status, 409);
  data.entries.forEach((e) => { e.amount_minor *= 1e10; });
  assert.equal((await send()).status, 400);
});
