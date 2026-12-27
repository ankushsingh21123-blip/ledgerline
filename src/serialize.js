'use strict';

function account(row) {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    type: row.type,
    currency: row.currency,
    allow_negative: row.allow_negative,
    created_at: row.created_at,
    balance_minor: row.balance_minor === undefined ? undefined : Number(row.balance_minor),
    posting_count: row.posting_count === undefined ? undefined : Number(row.posting_count),
    last_posted_at: row.last_posted_at ?? null,
  };
}

function posting(row) {
  return {
    posting_id: Number(row.posting_id ?? row.id),
    account_id: row.account_id,
    account_code: row.account_code,
    account_name: row.account_name,
    amount_minor: Number(row.amount_minor),
  };
}

function transaction(row) {
  return {
    id: row.id,
    reference: row.reference,
    description: row.description,
    occurred_at: row.occurred_at,
    created_at: row.created_at,
    reverses: row.reverses,
    reversed_by: row.reversed_by,
    postings: (row.postings || []).map(posting),
  };
}

module.exports = { account, posting, transaction };
