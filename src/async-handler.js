'use strict';

// Express 4 does not catch rejected promises from handlers, so every async
// handler goes through this wrapper and lands in the error middleware.
function asyncHandler(fn) {
  return function handle(req, res, next) {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

module.exports = { asyncHandler };
