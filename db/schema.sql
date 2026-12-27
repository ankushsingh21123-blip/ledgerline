-- Ledgerline schema.
--
-- Sign convention: debits are positive, credits are negative, and every
-- transaction must sum to zero. The zero-sum rule is enforced by a deferred
-- constraint trigger, not by the API, so an application bug cannot commit an
-- unbalanced ledger.
--
-- This file is idempotent: the app applies it at boot, and the test harness
-- applies it to a freshly dropped schema.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'account_type') THEN
    CREATE TYPE account_type AS ENUM ('asset', 'liability', 'equity', 'income', 'expense');
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS accounts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code           text NOT NULL UNIQUE,
  name           text NOT NULL,
  type           account_type NOT NULL,
  currency       text NOT NULL,
  allow_negative boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now(),
  archived_at    timestamptz,
  CONSTRAINT accounts_code_format      CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]{1,23}$'),
  CONSTRAINT accounts_name_length      CHECK (char_length(name) BETWEEN 2 AND 80),
  CONSTRAINT accounts_currency_format  CHECK (currency ~ '^[A-Z]{3}$')
);

CREATE TABLE IF NOT EXISTS transactions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference   text UNIQUE,
  description text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  created_at  timestamptz NOT NULL DEFAULT now(),
  reverses    uuid UNIQUE REFERENCES transactions (id),
  reversed_by uuid REFERENCES transactions (id),
  CONSTRAINT transactions_description_length CHECK (char_length(description) BETWEEN 3 AND 200)
);

CREATE TABLE IF NOT EXISTS postings (
  id             bigserial PRIMARY KEY,
  transaction_id uuid NOT NULL REFERENCES transactions (id),
  account_id     uuid NOT NULL REFERENCES accounts (id),
  amount_minor   bigint NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT postings_amount_nonzero CHECK (amount_minor <> 0),
  CONSTRAINT postings_amount_range   CHECK (amount_minor BETWEEN -1000000000000 AND 1000000000000)
);

CREATE INDEX IF NOT EXISTS postings_account_idx      ON postings (account_id, transaction_id);
CREATE INDEX IF NOT EXISTS postings_transaction_idx  ON postings (transaction_id);
CREATE INDEX IF NOT EXISTS transactions_occurred_idx ON transactions (occurred_at DESC);

-- A transaction is balanced when its postings sum to zero. The check is
-- deferred to commit time so a transaction row and its postings can be
-- inserted together in one statement batch.
CREATE OR REPLACE FUNCTION ledger_assert_balanced() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  total bigint;
  legs  int;
BEGIN
  SELECT coalesce(sum(amount_minor), 0), count(*) INTO total, legs
  FROM postings WHERE transaction_id = NEW.id;

  IF legs < 2 THEN
    RAISE EXCEPTION 'transaction % has % posting(s); a transaction needs at least two legs', NEW.id, legs
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  IF total <> 0 THEN
    RAISE EXCEPTION 'transaction % does not balance: postings sum to % minor units', NEW.id, total
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  RETURN NULL;
END
$$;

DROP TRIGGER IF EXISTS transactions_must_balance ON transactions;
CREATE CONSTRAINT TRIGGER transactions_must_balance
  AFTER INSERT ON transactions
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ledger_assert_balanced();

-- The ledger is append-only: corrections are new reversing transactions, never
-- edits, so history stays auditable.
CREATE OR REPLACE FUNCTION ledger_forbid_write() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'ledger rows are append-only; post a reversing transaction instead'
    USING ERRCODE = 'restrict_violation';
END
$$;

DROP TRIGGER IF EXISTS postings_append_only ON postings;
CREATE TRIGGER postings_append_only
  BEFORE UPDATE OR DELETE ON postings
  FOR EACH ROW EXECUTE FUNCTION ledger_forbid_write();

DROP TRIGGER IF EXISTS transactions_append_only ON transactions;
CREATE TRIGGER transactions_append_only
  BEFORE DELETE ON transactions
  FOR EACH ROW EXECUTE FUNCTION ledger_forbid_write();

-- The one column that may change on a transaction is reversed_by.
CREATE OR REPLACE FUNCTION ledger_guard_transaction_update() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.reference, NEW.description, NEW.occurred_at, NEW.created_at, NEW.reverses)
     IS DISTINCT FROM
     (OLD.id, OLD.reference, OLD.description, OLD.occurred_at, OLD.created_at, OLD.reverses)
  THEN
    RAISE EXCEPTION 'only reversed_by may change on a transaction; post a reversing transaction instead'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS transactions_guard_update ON transactions;
CREATE TRIGGER transactions_guard_update
  BEFORE UPDATE ON transactions
  FOR EACH ROW EXECUTE FUNCTION ledger_guard_transaction_update();

-- Balance per account. This is the join the account list, account detail and
-- trial balance endpoints are built on.
CREATE OR REPLACE VIEW account_balances AS
SELECT
  a.id,
  a.code,
  a.name,
  a.type,
  a.currency,
  a.allow_negative,
  a.created_at,
  coalesce(sum(p.amount_minor), 0)::bigint AS balance_minor,
  count(p.id)::int                        AS posting_count,
  max(p.created_at)                       AS last_posted_at
FROM accounts a
LEFT JOIN postings p ON p.account_id = a.id
GROUP BY a.id;
