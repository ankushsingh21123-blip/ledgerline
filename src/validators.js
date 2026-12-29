'use strict';

const { z } = require('zod');

const ACCOUNT_TYPES = ['asset', 'liability', 'equity', 'income', 'expense'];

const uuidParam = z.string().uuid('must be a UUID');

const accountCreate = z
  .object({
    code: z
      .string()
      .trim()
      .regex(
        /^[A-Z0-9][A-Z0-9_-]{1,23}$/,
        'code must be 2-24 characters of uppercase letters, digits, dash or underscore',
      ),
    name: z.string().trim().min(2).max(80),
    type: z.enum(ACCOUNT_TYPES),
    currency: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{3}$/, 'currency must be a three-letter ISO 4217 code'),
    allow_negative: z.boolean().optional(),
  })
  .strict();

// Query strings are not fully under the caller's control: proxies and hosting
// platforms append their own parameters, so unknown keys are stripped, not
// rejected. Request bodies are still validated strictly.
const accountListQuery = z.object({
  type: z.enum(ACCOUNT_TYPES).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

const entrySchema = z
  .object({
    account_id: z.string().uuid('account_id must be a UUID').toLowerCase(),
    amount_minor: z
      .number({ invalid_type_error: 'amount_minor must be a number of minor units' })
      .int('amount_minor must be an integer')
      .min(-1_000_000_000_000)
      .max(1_000_000_000_000)
      .refine((value) => value !== 0, 'amount_minor must not be zero'),
  })
  .strict();

const transactionCreate = z
  .object({
    description: z.string().trim().min(3).max(200),
    reference: z.string().trim().min(1).max(64).optional(),
    occurred_at: z.string().datetime({ offset: true }).optional(),
    entries: z.array(entrySchema).min(2, 'a transaction needs at least two entries').max(20),
  })
  .strict()
  .superRefine((value, ctx) => {
    const total = value.entries.reduce((sum, entry) => sum + entry.amount_minor, 0);
    if (total !== 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['entries'],
        message: `entries must sum to zero, they sum to ${total}`,
      });
    }
    const seen = new Set();
    for (const entry of value.entries) {
      if (seen.has(entry.account_id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['entries'],
          message: `account ${entry.account_id} appears more than once, combine the amounts`,
        });
        break;
      }
      seen.add(entry.account_id);
    }
  });

const transactionListQuery = z.object({
  account_id: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before: z.string().datetime({ offset: true }).optional(),
});

const statementQuery = z.object({
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
});

module.exports = {
  ACCOUNT_TYPES,
  uuidParam,
  accountCreate,
  accountListQuery,
  transactionCreate,
  transactionListQuery,
  statementQuery,
};
