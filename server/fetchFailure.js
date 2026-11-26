'use strict';

/**
 * Why a fetch() got no answer, in a few words for a log line. fetch itself reports every network
 * failure as "fetch failed" and keeps the reason (ECONNRESET, ENOTFOUND, …) in `cause`.
 * @param {Error} err what fetch() rejected with
 * @returns {string}
 */
function failureReason(err) {
  if (err.name === 'TimeoutError') return 'нет ответа за отведённое время';
  const cause = err.cause;
  return (cause && (cause.code || cause.message)) || err.message;
}

module.exports = { failureReason };
