# Ledgerline

A double-entry ledger API. Money moves between accounts as transactions built from postings that
must sum to zero, and that rule is enforced by the database itself: a deferred constraint trigger
rejects any transaction whose postings do not balance, even if a bug in the API lets one through.
Posted rows are append-only, so a mistake is fixed with a reversing transaction rather than an edit
and the history stays auditable.

- Live demo: https://ledgerline-mu-lyart.vercel.app (open instance, no login: anyone with the link
  can post to the same ledger, so treat it as public scratch space)
- Repository: https://github.com/ankushsingh21123-blip/ledgerline
- Stack: Node.js, Express, PostgreSQL, Zod
- Tests: 31, run with `npm test`

## What it does

- Create accounts (asset, liability, equity, income, expense) in a currency. Assets and expenses
  cannot be credited below zero by default; liability, equity and income accounts carry a credit
  balance, so a negative signed balance is normal there.
- Post a transaction: two or more postings that sum to zero, in one currency, with an optional
  idempotency key so a retried request cannot move money twice.
- Reverse a transaction: writes the opposite postings and links the two rows both ways. A reversal
  cannot itself be reversed, and a transaction can only be reversed once.
- Read balances per account, a running statement for one account with an opening balance and a
  window, and a trial balance that sums to zero in every currency.

## Quick start

```bash
docker compose up -d db                      # Postgres 16 on localhost:5432
export DATABASE_URL=postgres://ledger:ledger@localhost:5432/ledgerline
export TEST_DATABASE_URL=postgres://ledger:ledger@localhost:5432/ledgerline_test

npm install
npm test                                     # 31 tests against a real Postgres
npm start                                    # http://localhost:3000
```

`docker compose up -d db` creates the `ledgerline` database only. Create the test database once:

```bash
docker compose exec db createdb -U ledger ledgerline_test
```

The schema lives in `db/schema.sql` and is applied automatically at boot (and by the test harness).
It is idempotent, so starting the app against an empty database is enough to set it up.

## API


A double-entry ledger API. Money moves between accounts as transactions built from postings that
must sum to zero, and that rule is enforced by the database itself: a deferred constraint trigger
rejects any transaction whose postings do not balance, even if a bug in the API lets one through.
Posted rows are append-only, so a mistake is fixed with a reversing transaction rather than an edit
and the history stays auditable.

- Live demo: https://ledgerline-mu-lyart.vercel.app (open instance, no login: anyone with the link
  can post to the same ledger, so treat it as public scratch space)
- Repository: https://github.com/ankushsingh21123-blip/ledgerline
- Stack: Node.js, Express, PostgreSQL, Zod
- Tests: 31, run with `npm test`

## What it does

- Create accounts (asset, liability, equity, income, expense) in a currency. Assets and expenses
  cannot be credited below zero by default; liability, equity and income accounts carry a credit
  balance, so a negative signed balance is normal there.
- Post a transaction: two or more postings that sum to zero, in one currency, with an optional
  idempotency key so a retried request cannot move money twice.
- Reverse a transaction: writes the opposite postings and links the two rows both ways. A reversal
  cannot itself be reversed, and a transaction can only be reversed once.
- Read balances per account, a running statement for one account with an opening balance and a
  window, and a trial balance that sums to zero in every currency.

## Quick start

```bash
docker compose up -d db                      # Postgres 16 on localhost:5432
export DATABASE_URL=postgres://ledger:ledger@localhost:5432/ledgerline
export TEST_DATABASE_URL=postgres://ledger:ledger@localhost:5432/ledgerline_test

npm install
npm test                                     # 31 tests against a real Postgres
npm start                                    # http://localhost:3000
```

`docker compose up -d db` creates the `ledgerline` database only. Create the test database once:

```bash
docker compose exec db createdb -U ledger ledgerline_test
```

The schema lives in `db/schema.sql` and is applied automatically at boot (and by the test harness).
It is idempotent, so starting the app against an empty database is enough to set it up.

## API

All request and response bodies are JSON. Errors use one shape:

```json
{ "error": { "code": "insufficient_funds", "message": "account CASH-INR would fall to -5000 minor units",
             "details": { "account_code": "CASH-INR", "balance_minor": 0, "resulting_balance_minor": -5000 } } }
```

| Method | Path | What it does |
| --- | --- | --- |
| GET | `/health` | Liveness plus a database round trip |
| POST | `/accounts` | Create an account |
| GET | `/accounts?type=asset&limit=100` | List accounts with balances |
| GET | `/accounts/:id` | One account, balance and its 20 most recent postings |
| GET | `/accounts/:id/statement?from=&to=` | Running balance with an opening balance for the window |
| POST | `/transactions` | Post a balanced transaction |
| GET | `/transactions?account_id=&limit=&before=` | Transactions, newest first, optionally for one account |
| GET | `/transactions/:id` | One transaction with its postings |
| POST | `/transactions/:id/reverse` | Reverse a transaction |
| GET | `/reports/trial-balance` | Totals by account type and currency, with a balanced check |

### Create two accounts

```bash
curl -s localhost:3000/accounts -H 'content-type: application/json' \
  -d '{"code":"CASH-INR","name":"Cash on hand","type":"asset","currency":"INR"}'

curl -s localhost:3000/accounts -H 'content-type: application/json' \
  -d '{"code":"SALES-INR","name":"Sales","type":"income","currency":"INR"}'
```

### Post a transaction

Debits are positive, credits negative, and the entries must sum to zero. Amounts are integer minor
units (paise, cents), so no rounding drift can enter a balance.

```bash
curl -s localhost:3000/transactions -H 'content-type: application/json' \
  -H 'Idempotency-Key: sale-2026-12-27-001' \
  -d '{"description":"Cash sale","entries":[
        {"account_id":"<cash-id>","amount_minor":250000},
        {"account_id":"<sales-id>","amount_minor":-250000}]}'
```

A transaction that does not balance is rejected before it reaches the database:

```json
{ "error": { "code": "invalid_request", "message": "request failed validation",
             "details": [{ "path": "entries", "message": "entries must sum to zero, they sum to -100" }] } }
```

### Reverse it

```bash
curl -s -X POST localhost:3000/transactions/<transaction-id>/reverse
```

## Schema

Three tables, one view, four triggers:

```
accounts(id, code unique, name, type account_type, currency, allow_negative, created_at, archived_at)
transactions(id, reference unique, description, occurred_at, created_at, reverses → transactions, reversed_by → transactions)
postings(id, transaction_id → transactions, account_id → accounts, amount_minor bigint, created_at)

view account_balances = accounts LEFT JOIN postings, with balance_minor, posting_count, last_posted_at
```

- `transactions_must_balance`: a deferred constraint trigger that raises at commit unless the
  transaction has at least two postings that sum to exactly zero.
- `postings_append_only` / `transactions_append_only`: reject UPDATE and DELETE on posted rows.
- `transactions_guard_update`: the only column that may change on a transaction is `reversed_by`.

## Design decisions

**Amounts are integers in minor units.** `bigint` in Postgres, bounded by a check constraint to
+/- 1e12, and parsed to JS numbers only where that is provably safe. No floats anywhere in the
money path.

**Signed postings, debit positive.** A balance is just `sum(amount_minor)`, so the trial balance
across a currency always sums to zero by construction, and any drift shows up immediately.

**The database owns the invariant.** The API validates the request, but the balance rule, the
append-only rule and the currency/type checks live in the schema. A direct `INSERT` that bypasses
the API still cannot commit an unbalanced transaction; there is a test for exactly that.

**Concurrency.** Posting takes row locks on every account it touches, in sorted id order, then reads
the current balances inside the same transaction. Two concurrent transfers cannot both pass a funds
check on the same balance, and the consistent lock order avoids deadlocks. A test fires five
concurrent transfers of 200.00 against a 500.00 balance and asserts that exactly two succeed.

**Idempotency.** `Idempotency-Key` (or a body `reference`) is stored as a unique `reference`. A
replay returns the original transaction with `Idempotent-Replay: true` instead of posting again; a
race between two identical requests is resolved by the unique index.

**Errors are specific.** Validation failures carry a `path` and a message per field; business
failures carry a stable code (`insufficient_funds`, `currency_mismatch`, `already_reversed`,
`cannot_reverse_reversal`, `account_archived`); Postgres constraint violations are mapped to 400,
409 or 422 rather than leaking as 500s.

## Deployment

The demo runs as a single Vercel serverless function (`api/index.js` exports the Express app;
`vercel.json` rewrites the API paths to it) against a Neon Postgres database on its free tier,
connected through Vercel's storage integration. Nothing here needs a paid plan or a card. The schema
is applied at boot under an advisory lock, so a fresh database initialises itself on the first
request. The public page in `public/` is the small console that talks to the same API.

## What this is not

- There is no authentication. The hosted demo is an open instance: anyone with the link can create
  accounts and post transactions to the same ledger, so treat it as public scratch space.
- One currency per transaction. There is no FX conversion and no currency translation.
- No period close, no interest, no accruals, no reporting beyond the trial balance and account
  statements. It is a ledger core, not an accounting package.

## Attribution

Written by Claude (Anthropic), working through Instinct, on Ankush Singh's brief and under his
direction. The schema, routes, tests and page were produced that way; no third-party application
code was copied. It stands on three open-source libraries, all MIT licensed:
[Express](https://expressjs.com/) for HTTP, [node-postgres (`pg`)](https://node-postgres.com/) for
the database driver, and [Zod](https://zod.dev/) for request validation.

## Licence

MIT. See [LICENSE](LICENSE).
