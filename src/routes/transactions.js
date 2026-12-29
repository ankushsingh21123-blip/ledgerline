'use strict';

const express = require('express');
const { query, withTransaction } = require('../db');
const { notFound, conflict, unprocessable } = require('../errors');
const { asyncHandler } = require('../async-handler');
const { uuidParam, transactionCreate, transactionListQuery } = require('../validators');
const serialize = require('../serialize');

const router = express.Router();

const TRANSACTION_SELECT = `
  SELECT t.id, t.reference, t.description, t.occurred_at, t.created_at,
         t.reverses, t.reversed_by,
         coalesce(
           json_agg(
             json_build_object(
               'posting_id', p.id,
               'account_id', p.account_id,
               'account_code', a.code,
               'account_name', a.name,
               'amount_minor', p.amount_minor
             ) ORDER BY p.id
           ) FILTER (WHERE p.id IS NOT NULL),
           '[]'::json
         ) AS postings
    FROM transactions t
    LEFT JOIN postings p ON p.transaction_id = t.id
    LEFT JOIN accounts a ON a.id = p.account_id
`;

async function loadTransaction(id) {
  const { rows } = await query(`${TRANSACTION_SELECT} WHERE t.id = $1 GROUP BY t.id`, [id]);
  return rows[0] || null;
}

async function validatePostings(client, entries) {
  const accountIds = [...new Set(entries.map((entry) => entry.account_id))].sort();

  // Row locks on the accounts involved serialise concurrent postings that
  // touch the same accounts, so two requests cannot both pass the funds
  // check on the same balance. Sorted ids keep lock order consistent.
  const { rows: accounts } = await client.query(
    `SELECT id, code, currency, allow_negative, archived_at
       FROM accounts
      WHERE id = ANY($1::uuid[])
      ORDER BY id
      FOR UPDATE`,
    [accountIds],
  );

  if (accounts.length !== accountIds.length) {
    const found = new Set(accounts.map((account) => account.id));
    throw notFound('one or more accounts do not exist', {
      missing_account_ids: accountIds.filter((id) => !found.has(id)),
    });
  }

  const archived = accounts.filter((account) => account.archived_at);
  if (archived.length > 0) {
    throw unprocessable(
      'account_archived',
      `account ${archived[0].code} is archived and cannot receive postings`,
      { account_ids: archived.map((account) => account.id) },
    );
  }

  const currencies = [...new Set(accounts.map((account) => account.currency))];
  if (currencies.length > 1) {
    throw unprocessable(
      'currency_mismatch',
      `a transaction must stay in one currency, got ${currencies.join(', ')}`,
      { currencies },
    );
  }

  const { rows: balanceRows } = await client.query(
    `SELECT account_id, coalesce(sum(amount_minor), 0)::bigint AS balance
       FROM postings
      WHERE account_id = ANY($1::uuid[])
      GROUP BY account_id`,
    [accountIds],
  );
  const balances = new Map(balanceRows.map((row) => [row.account_id, Number(row.balance)]));

  const deltas = new Map();
  for (const entry of entries) {
    deltas.set(entry.account_id, (deltas.get(entry.account_id) || 0) + entry.amount_minor);
  }

  for (const account of accounts) {
    if (account.allow_negative) continue;
    const balance = balances.get(account.id) || 0;
    const resulting = balance + (deltas.get(account.id) || 0);
    if (resulting < 0) {
      throw unprocessable(
        'insufficient_funds',
        `account ${account.code} would fall to ${resulting} minor units`,
        {
          account_id: account.id,
          account_code: account.code,
          balance_minor: balance,
          resulting_balance_minor: resulting,
        },
      );
    }
  }
}

async function replayTransaction(client, reference, input) {
  const { rows: [saved] } = await client.query(
    TRANSACTION_SELECT +
      ' WHERE t.reference = $1 AND ($2::timestamptz IS NULL OR t.occurred_at = $2) GROUP BY t.id',
    [reference, input.occurred_at ?? null],
  );
  const amounts = new Map(input.entries.map((entry) => [entry.account_id, entry.amount_minor]));
  if (!saved || saved.description !== input.description ||
      saved.postings.length !== amounts.size ||
      saved.postings.some((p) => amounts.get(p.account_id) !== p.amount_minor)) {
    throw conflict('idempotency_conflict', 'this reference already identifies a different transaction');
  }
  return { id: saved.id, replayed: true };
}

router.post(
  '/',
  asyncHandler(async (req, res) => {
    const input = transactionCreate.parse(req.body);
    const reference = (req.get('Idempotency-Key') || input.reference || '').trim() || null;
    const result = await withTransaction(async (client) => {
      // Reserve the reference first. Concurrent retries wait for the winner
      // before checking funds that the winning transaction may have spent.
      const { rows: [created] } = await client.query(
        'INSERT INTO transactions (reference, description, occurred_at) ' +
        'VALUES ($1, $2, coalesce($3::timestamptz, now())) ' +
        'ON CONFLICT (reference) DO NOTHING RETURNING id',
        [reference, input.description, input.occurred_at ?? null],
      );
      if (!created) return replayTransaction(client, reference, input);

      await validatePostings(client, input.entries);
      for (const entry of input.entries) {
        await client.query(
          'INSERT INTO postings (transaction_id, account_id, amount_minor) VALUES ($1, $2, $3)',
          [created.id, entry.account_id, entry.amount_minor],
        );
      }
      return { id: created.id, replayed: false };
    });

    if (result.replayed) res.set('Idempotent-Replay', 'true');
    const transaction = serialize.transaction(await loadTransaction(result.id));
    res.status(result.replayed ? 200 : 201).json({ transaction });
  }),
);

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const { account_id: accountId, limit, before } = transactionListQuery.parse(req.query);

    const { rows } = await query(
      `${TRANSACTION_SELECT}
        WHERE ($1::uuid IS NULL OR EXISTS (
                SELECT 1 FROM postings pp
                 WHERE pp.transaction_id = t.id AND pp.account_id = $1))
          AND ($2::timestamptz IS NULL OR t.occurred_at < $2)
        GROUP BY t.id
        ORDER BY t.occurred_at DESC, t.id DESC
        LIMIT $3`,
      [accountId ?? null, before ?? null, limit],
    );

    res.json({ transactions: rows.map(serialize.transaction), count: rows.length });
  }),
);

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const transaction = await loadTransaction(id);
    if (!transaction) throw notFound('transaction not found', { transaction_id: id });
    res.json({ transaction: serialize.transaction(transaction) });
  }),
);

router.post(
  '/:id/reverse',
  asyncHandler(async (req, res) => {
    const id = uuidParam.parse(req.params.id);

    const reversalId = await withTransaction(async (client) => {
      const { rows: originals } = await client.query(
        'SELECT id, description, reverses, reversed_by FROM transactions WHERE id = $1 FOR UPDATE',
        [id],
      );
      const original = originals[0];
      if (!original) throw notFound('transaction not found', { transaction_id: id });
      if (original.reversed_by) {
        throw conflict('already_reversed', 'this transaction has already been reversed', {
          transaction_id: id,
          reversed_by: original.reversed_by,
        });
      }
      if (original.reverses) {
        throw conflict('cannot_reverse_reversal', 'a reversal cannot itself be reversed', {
          transaction_id: id,
        });
      }

      const { rows: postings } = await client.query(
        'SELECT account_id, amount_minor FROM postings WHERE transaction_id = $1 ORDER BY id',
        [id],
      );

      const reversed = postings.map(({ account_id, amount_minor }) => ({
        account_id,
        amount_minor: -Number(amount_minor),
      }));
      await validatePostings(client, reversed);

      const description = `Reversal of: ${original.description}`.slice(0, 200);
      const { rows: created } = await client.query(
        `INSERT INTO transactions (description, occurred_at, reverses)
         VALUES ($1, now(), $2)
         RETURNING id`,
        [description, id],
      );

      for (const posting of reversed) {
        await client.query(
          `INSERT INTO postings (transaction_id, account_id, amount_minor)
           VALUES ($1, $2, $3)`,
          [created[0].id, posting.account_id, posting.amount_minor],
        );
      }

      await client.query('UPDATE transactions SET reversed_by = $1 WHERE id = $2', [
        created[0].id,
        id,
      ]);

      return created[0].id;
    });

    res.status(201).json({ transaction: serialize.transaction(await loadTransaction(reversalId)) });
  }),
);

module.exports = router;
