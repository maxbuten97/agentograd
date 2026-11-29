/**
 * Lines of a Claude Code transcript, as tests write them: a turn that begins with a prompt, calls
 * tools and says its last words — or is refused by the API. Shaped after real transcripts (CLI 2.1).
 * Times are given in milliseconds from NOON.
 *
 * (The kit is kept outside test/: the test runner takes every file of that folder for a test.)
 */

/** Noon of a fixed day on this computer's clock, whatever its time zone is. */
const NOON = new Date(2026, 10, 24, 12).getTime();
const iso = (ms: number) => new Date(NOON + ms).toISOString();
const SHOP = 'C:\\work\\shop';
const MODEL = 'claude-fable-5-2';

const prompt = (ms: number, text = 'Почини вход') => ({ type: 'user', timestamp: iso(ms), cwd: SHOP, origin: { kind: 'human' }, message: { role: 'user', content: text } });
/**
 * The prompt a session is woken with when a hook that runs in the background hands it a text: as
 * Claude Code 2.1.327 writes it (a notification of a task, with the text as the hook's "blocking
 * error"). This is how a letter from Telegram reaches a session (server/waiter.ts).
 */
const handed = (ms: number, text: string, hook = 'Stop') => ({
  type: 'user',
  timestamp: iso(ms),
  cwd: SHOP,
  origin: { kind: 'task-notification', producer: 'session-task' },
  promptSource: 'system',
  message: { role: 'user', content: `<task-notification>
<summary>Stop hook feedback</summary>
</task-notification>
<system-reminder>
Stop hook blocking error from command "${hook}": ${text}
</system-reminder>` },
});
/** A request to the model: the line names the model that is asked. */
const request = (ms: number, model = MODEL) => ({ type: 'api-request', timestamp: iso(ms), querySource: 'sdk', params: { model } });
/** One line of the agent's message `id`: a message is written a block to a line. */
const lineOf = (ms: number, id: string, block: object, stop: string) => ({ type: 'assistant', timestamp: iso(ms), uuid: `line-${ms}`, cwd: SHOP, message: { id, role: 'assistant', model: MODEL, stop_reason: stop, content: [block] } });
const call = (ms: number, id: string, toolId: string, name: string, input = {}) => lineOf(ms, id, { type: 'tool_use', id: toolId, name, input }, 'tool_use');
const says = (ms: number, id: string, text: string, stop = 'end_turn') => lineOf(ms, id, { type: 'text', text }, stop);
const thinks = (ms: number, id: string, stop = 'end_turn') => lineOf(ms, id, { type: 'thinking', thinking: '…' }, stop);
const result = (ms: number, toolId: string, isError = false) => ({ type: 'user', timestamp: iso(ms), cwd: SHOP, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolId, is_error: isError, content: 'ok' }] } });
/**
 * The compaction of a session's context: the boundary the harness writes when it is done.
 * @param trigger who asked for it, as 2.1.3xx says with the boundary: the harness
 *        itself (a prompt found the context full), or the person; a boundary of a harness that did not say, when left out
 */
const compacted = (ms: number, trigger?: 'auto'|'manual') => ({ type: 'system', subtype: 'compact_boundary', timestamp: iso(ms), ...(trigger ? { compactMetadata: { trigger, preTokens: 900000 } } : {}) });

/**
 * What the harness writes in the agent's name when the API refuses a request: a message of a model
 * that is none, with what the API answered beside it.
 * @param fields what the entry says of the refusal (`error`, `apiError`, …)
 * @param text what the person is shown
 */
const refusal = <Fields extends object>(ms: number, fields: Fields, text: string) => ({
  // (the status is 429 unless the fields say another, or that there is none: said so widely that both can be said)
  type: 'assistant', timestamp: iso(ms), uuid: `line-${ms}`, cwd: SHOP, isApiErrorMessage: true, apiErrorStatus: 429 as number|undefined, ...fields,
  message: { id: `refusal-${ms}`, role: 'assistant', model: '<synthetic>', stop_reason: 'stop_sequence', stop_sequence: '', type: 'message', content: [{ type: 'text', text }] },
});

const info = (rateLimitType: string, resetsAt: string | number | boolean | number[] | { seconds: number; } | null | undefined, why = 'org_level_disabled') => ({ status: 'rejected', resetsAt, rateLimitType, overageStatus: 'rejected', overageDisabledReason: why, isUsingOverage: false });
const DETAILS = '429 {"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed your account\'s rate limit. Please try again later."},"request_id":"req_1"}';

/**
 * The refusals for a limit of the account, one of every sort met in real transcripts, with the
 * fields they had there. `resetsAt` is in seconds, as the API gives it.
 */
const LIMIT_REFUSALS = {
  /** "You've hit your 5-hour limit" (also worded "your session limit") */
  hours: (ms: number, resetsAt: number | string | boolean | number[] | { seconds: number; } | null | undefined) => refusal(ms, {
    error: 'rate_limit', apiError: 'usage_limit_reached', apiErrorType: 'rate_limit_error',
    apiErrorParams: { rate_limit_info: info('five_hour', resetsAt) },
    quotaLimits: { ...info('five_hour', resetsAt), unifiedRateLimitFallbackAvailable: false },
  }, "You've hit your 5-hour limit · resets 10:10pm (Asia/Tomsk)"),
  /** "You've hit your weekly limit" */
  week: (ms: number, resetsAt: number) => refusal(ms, {
    error: 'rate_limit', apiError: 'usage_limit_reached',
    apiErrorParams: { rate_limit_info: info('seven_day', resetsAt) },
    quotaLimits: { ...info('seven_day', resetsAt), unifiedRateLimitFallbackAvailable: false },
  }, "You've hit your weekly limit · resets Oct 26, 5pm (Europe/Moscow)"),
  /** "You've hit your Fable limit": the allowance of one model, while another still answers */
  modelWithFallback: (ms: number, resetsAt: number) => refusal(ms, {
    error: 'rate_limit', apiError: 'usage_limit_reached', apiErrorType: 'rate_limit_error',
    apiErrorParams: { rate_limit_info: info('seven_day_overage_included', resetsAt) },
    quotaLimits: { ...info('seven_day_overage_included', resetsAt), unifiedRateLimitFallbackAvailable: true },
  }, "You've hit your Fable limit · resets 9pm (Asia/Tomsk). Switch to another model to continue."),
  /** "You're out of usage credits. Switch to another model": no `quotaLimits` beside it */
  modelNeedsCredits: (ms: number, resetsAt: number) => refusal(ms, {
    error: 'rate_limit', apiError: 'model_requires_usage_credits', errorDetails: DETAILS,
    apiErrorParams: { rate_limit_info: info('seven_day_overage_included', resetsAt, 'out_of_credits') },
  }, "You're out of usage credits. Switch to another model, or manage usage in settings."),
  /** "You've reached your Fable limit. Switch to another model to continue.": nothing about when it is lifted */
  modelUntimed: (ms: number) => refusal(ms, {
    error: 'rate_limit', apiError: 'model_requires_usage_credits', errorDetails: DETAILS,
  }, "You've reached your Fable limit. Switch to another model to continue."),
};

/** Refusals that tell of no limit of the account, as the harness writes them. */
const OTHER_REFUSALS = {
  connection: (ms: number) => refusal(ms, { error: 'server_error', apiError: 'connection_failed', apiErrorStatus: undefined }, 'API Error: Connection lost mid-response.'),
  blocked: (ms: number) => refusal(ms, { error: 'invalid_request', apiError: 'network_edge_blocked', apiErrorStatus: 403 }, "API Error: Request blocked before it reached Anthropic's API"),
  signIn: (ms: number) => refusal(ms, { error: 'authentication_failed', apiErrorStatus: 401 }, 'Failed to authenticate. API Error: 401 OAuth access token has expired'),
  tooLong: (ms: number) => refusal(ms, { error: 'invalid_request', apiErrorStatus: undefined }, 'Prompt is too long'),
  /**
   * Asked too fast: a refusal that names no allowance and no moment. (Made up: none was met in the
   * transcripts read. It stands for whatever `rate_limit` the harness may write without those.)
   */
  tooFast: (ms: number) => refusal(ms, { error: 'rate_limit', errorDetails: DETAILS }, 'API Error: Rate limit reached'),
};

export { NOON, SHOP, MODEL, iso, prompt, handed, request, lineOf, call, says, thinks, result, compacted, refusal, LIMIT_REFUSALS, OTHER_REFUSALS };
