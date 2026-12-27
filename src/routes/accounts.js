'use strict';

const express = require('express');
const { query } = require('../db');
const { notFound } = require('../errors');
const { asyncHandler } = require('../async-handler');
const { uuidParam, accountCreate, accountListQuery, statementQuery } = require('../validators');
const serialize = require('../serialize');

const router = express.Router();

// Assets and expenses normally cannot go below zero; liability, equity and
// income accounts carry a credit balance, so a negative signed balance is
// normal there.
const DEFAULT_ALLOW_NEGATIVE = {
  asset: false,
  expense: false,
  liability: true,
  equity: true,
  income: true,
};

router.post(
  '/',
  asyncHandler(async (req, res) => {
    const input = accountCreate.parse(req.body);
    const allowNegative = input.allow_negative ?? DEFAULT_ALLOW_NEGATIVE[input.type];

    const { rows } = await query(
      `INSERT INTO accounts (code, name, type, currency, allow_negative)
       VALUES ($1, $2, $3::account_type, $4, $5)
       RETURNING id, code, name, type, currency, allow_negative, created_at`,
      [input.code, input.name, input.type, input.currency, allowNegative],
    );

    res.status(201).json({
      account: { ...serialize.account(rows[0]), balance_minor: 0, posting_count: 0 },
    });
  }),
);

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const { type, limit } = accountListQuery.parse(req.query);

    const { rows } = await query(
      `SELECT id, code, name, type, currency, allow_negative, created_at,
              balance_minor, posting_count, last_posted_at
         FROM account_balances
        WHERE ($1::account_type IS NULL OR type = $1::account_type)
        ORDER BY code
        LIMIT $2`,
      [type ?? null, limit],
    );

    res.json({ accounts: rows.map(serialize.account), count: rows.length });
  }),
);

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const id = uuidParam.parse(req.params.id);

    const { rows } = await query(
      `SELECT id, code, name, type, currency, allow_negative, created_at,
              balance_minor, posting_count, last_posted_at
         FROM account_balances
        WHERE id = $1`,
      [id],
    );
    if (rows.length === 0) throw notFound('account not found', { account_id: id });

    const { rows: postings } = await query(
      `SELECT p.id AS posting_id, p.amount_minor, p.created_at,
              t.id AS transaction_id, t.description, t.occurred_at
         FROM postings p
         JOIN transactions t ON t.id = p.transaction_id
        WHERE p.account_id = $1
        ORDER BY t.occurred_at DESC, p.id DESC
        LIMIT 20`,
      [id],
    );

    res.json({
      account: serialize.account(rows[0]),
      recent_postings: postings.map((row) => ({
        posting_id: Number(row.posting_id),
        transaction_id: row.transaction_id,
        description: row.description,
        occurred_at: row.occurred_at,
        amount_minor: Number(row.amount_minor),
      })),
    });
  }),
);

router.get(
  '/:id/statement',
  asyncHandler(async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const { from, to } = statementQuery.parse(req.query);

    const { rows: accountRows } = await query('SELECT * FROM account_balances WHERE id = $1', [id]);
    if (accountRows.length === 0) throw notFound('account not found', { account_id: id });

    const { rows: openingRows } = await query(
      `SELECT coalesce(sum(p.amount_minor), 0)::bigint AS balance_minor
         FROM postings p
         JOIN transactions t ON t.id = p.transaction_id
        WHERE p.account_id = $1
          AND $2::timestamptz IS NOT NULL
          AND t.occurred_at < $2`,
      [id, from ?? null],
    );
    const openingBalance = Number(openingRows[0].balance_minor);

    const { rows } = await query(
      `SELECT t.id AS transaction_id, t.occurred_at, t.description,
              p.id AS posting_id, p.amount_minor,
              sum(p.amount_minor) OVER (ORDER BY t.occurred_at, p.id) AS period_running_minor
         FROM postings p
         JOIN transactions t ON t.id = p.transaction_id
        WHERE p.account_id = $1
          AND ($2::timestamptz IS NULL OR t.occurred_at >= $2)
          AND ($3::timestamptz IS NULL OR t.occurred_at <= $3)
        ORDER BY t.occurred_at, p.id`,
      [id, from ?? null, to ?? null],
    );

    res.json({
      account: serialize.account(accountRows[0]),
      window: { from: from ?? null, to: to ?? null },
      opening_balance_minor: openingBalance,
      closing_balance_minor: openingBalance + Number(rows.length ? rows[rows.length - 1].period_running_minor : 0),
      entries: rows.map((row) => ({
        transaction_id: row.transaction_id,
        occurred_at: row.occurred_at,
        description: row.description,
        amount_minor: Number(row.amount_minor),
        running_balance_minor: openingBalance + Number(row.period_running_minor),
      })),
    });
  }),
);

module.exports = router;
