'use strict';

const express = require('express');
const { query } = require('../db');
const { asyncHandler } = require('../async-handler');

const router = express.Router();

router.get(
  '/trial-balance',
  asyncHandler(async (req, res) => {
    const { rows } = await query(
      `SELECT b.currency,
              a.type::text AS type,
              count(*)::int AS accounts,
              coalesce(sum(b.balance_minor), 0)::bigint AS total_minor
         FROM accounts a
         JOIN account_balances b ON b.id = a.id
        GROUP BY b.currency, a.type
        ORDER BY b.currency, a.type`,
    );

    const byCurrency = new Map();
    for (const row of rows) {
      if (!byCurrency.has(row.currency)) {
        byCurrency.set(row.currency, { currency: row.currency, totals_by_type: [], total_minor: 0 });
      }
      const bucket = byCurrency.get(row.currency);
      bucket.totals_by_type.push({
        type: row.type,
        accounts: Number(row.accounts),
        total_minor: Number(row.total_minor),
      });
      bucket.total_minor += Number(row.total_minor);
    }

    const currencies = [...byCurrency.values()].map((bucket) => ({
      ...bucket,
      balanced: bucket.total_minor === 0,
    }));

    const { rows: accounts } = await query(
      `SELECT id, code, name, type, currency, balance_minor, posting_count
         FROM account_balances
        ORDER BY currency, type, code`,
    );

    res.json({
      note: 'Balances are signed: debit positive, credit negative. A healthy ledger sums to zero per currency.',
      balanced: currencies.every((bucket) => bucket.balanced),
      currencies,
      accounts: accounts.map((row) => ({
        id: row.id,
        code: row.code,
        name: row.name,
        type: row.type,
        currency: row.currency,
        balance_minor: Number(row.balance_minor),
        posting_count: Number(row.posting_count),
      })),
    });
  }),
);

module.exports = router;
