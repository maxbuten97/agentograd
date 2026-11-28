/**
 * A limit of the Claude account that a turn ran into: which one, and when it will be lifted.
 *
 * The harness writes it into the transcript with the message that ends the turn, and not as words
 * only: the entry says `error: "rate_limit"` and carries what the API answered —
 *   quotaLimits                      { rateLimitType, resetsAt, unifiedRateLimitFallbackAvailable }
 *   apiErrorParams.rate_limit_info   { rateLimitType, resetsAt }, also where the first is missing
 *   apiError                         "usage_limit_reached" | "model_requires_usage_credits"
 * `resetsAt` is in seconds. That is what is read here; the wording of the message is never looked at.
 *
 * Verified against the transcripts of CLI 2.1 (38 such entries), where the harness words them so:
 *   five_hour                                    "You've hit your 5-hour limit" / "session limit"
 *   seven_day                                    "You've hit your weekly limit"
 *   a fallback is available                      "You've hit your Fable limit"
 *   model_requires_usage_credits                 "You've reached your Fable limit. Switch to another model" /
 *                                                "You're out of usage credits. Switch to another model"
 *                                                (five of the nine say nothing of when it is lifted)
 */

import type { Limit } from '../types/facts.ts';

/**
 * `rateLimitType` of the API -> the kind of limit the town speaks of, for the allowances of the whole account.
 * (Asked with null where an entry names no type: what is no type of the table is not in it.)
 */
const KINDS: Map<string|null, Limit['kind']> = new Map([
  ['five_hour', 'hours'],
  ['seven_day', 'week'],
]);

/** A moment in seconds that a calendar has (the year 5138 is far enough). */
const SECONDS_MAX = 1e11;

/**
 * Whether something is a record of JSON (and no list of it): an entry of a transcript, or a part of one.
 * What is in it is whatever the harness wrote: every field is looked at where it is read.
 */
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * The limit a transcript entry tells of, as the town speaks of it: `Limit` of types/facts.d.ts, the
 * shape that travels with the sheet of a session. What it says, as it is made here:
 *   kind       `hours`: the allowance of five hours; `week`: of a week; `model`: the allowance of the
 *              model the session runs on (another model still answers); `other`: a limit of the
 *              account of a sort not known here
 *   resetsAt   when it will be lifted, epoch milliseconds; null where the API did not say
 * @param entry a transcript entry the harness wrote for a request the API refused
 * @returns null when the entry tells of no limit of the account (another error, or a
 *          refusal for asking too fast, which passes by itself)
 */
function limitOf(entry: unknown): Limit|null {
  if (!isRecord(entry) || entry.error !== 'rate_limit') return null;
  const quota = isRecord(entry.quotaLimits) ? entry.quotaLimits : null;
  const info = isRecord(entry.apiErrorParams) && isRecord(entry.apiErrorParams.rate_limit_info) ? entry.apiErrorParams.rate_limit_info : null;
  const told = quota || info;
  const ofModel = entry.apiError === 'model_requires_usage_credits' || Boolean(told && told.unifiedRateLimitFallbackAvailable === true);
  if (!told && !ofModel && entry.apiError !== 'usage_limit_reached') return null;

  /**
   * (Whatever the harness wrote there. That it is a number is seen to in the next line, by a check the
   * compiler does not follow: so to the compiler it is of any type.)
   */
  const at: any = told ? told.resetsAt : null;
  const resetsAt = Number.isFinite(at) && at > 0 && at < SECONDS_MAX ? Math.round(at * 1000) : null;
  const type = told && typeof told.rateLimitType === 'string' ? told.rateLimitType : null;
  return { kind: ofModel ? 'model' : KINDS.get(type) || 'other', resetsAt };
}

export { limitOf };
