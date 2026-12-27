'use strict';

class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const invalid = (message, details) => new ApiError(400, 'invalid_request', message, details);
const notFound = (message = 'resource not found', details) => new ApiError(404, 'not_found', message, details);
const conflict = (code, message, details) => new ApiError(409, code, message, details);
const unprocessable = (code, message, details) => new ApiError(422, code, message, details);

// Postgres SQLSTATE codes the API can explain to a caller instead of returning 500.
const PG_ERRORS = {
  '23505': [409, 'conflict'], // unique_violation
  '23503': [422, 'invalid_reference'], // foreign_key_violation
  '23514': [422, 'constraint_violation'], // check_violation
  '23000': [422, 'unbalanced_transaction'], // integrity_constraint_violation (from the balance trigger)
  '23001': [422, 'append_only_ledger'], // restrict_violation (append-only triggers)
  '22P02': [400, 'invalid_identifier'], // invalid_text_representation, e.g. a malformed UUID
  '40001': [409, 'serialization_failure'],
  '40P01': [409, 'deadlock_detected'],
  '55000': [409, 'invalid_state'],
};

function toApiError(err) {
  if (err instanceof ApiError) return err;

  if (err && err.name === 'ZodError') {
    return invalid(
      'request failed validation',
      err.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
    );
  }

  if (err && err.code && PG_ERRORS[err.code]) {
    const [status, code] = PG_ERRORS[err.code];
    return new ApiError(status, code, err.detail || err.message, {
      constraint: err.constraint || null,
    });
  }

  return null;
}

module.exports = { ApiError, invalid, notFound, conflict, unprocessable, toApiError };
