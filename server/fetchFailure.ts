import { isRecord } from './record.ts';

/**
 * Why a fetch() got no answer, in a few words for a log line. fetch itself reports every network
 * failure as "fetch failed" and keeps the reason (ECONNRESET, ENOTFOUND, …) in `cause`.
 * @param err what fetch() rejected with: an error of its own making, or whatever the signal that ended
 *        the request was ended with
 */
function failureReason(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  if (err.name === 'TimeoutError') return 'нет ответа за отведённое время';
  /**
   * (What stood in the way, as fetch keeps it: an error of the system or of the network library, of a
   * shape nobody vouches for. Its code is told, or else its own words.)
   */
  const cause = isRecord(err.cause) ? err.cause : null;
  const told = cause && (cause.code || cause.message);
  return told ? String(told) : err.message;
}

export { failureReason };
