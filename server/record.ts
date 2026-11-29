/**
 * What another program wrote, once it is parsed: a settings file, an entry of a transcript, what a hook
 * is told, an answer of a server. Nobody vouches for its shape, so it is of no known type until it is
 * looked at; and the first look, wherever it is taken, is whether it is a record at all.
 */

/**
 * Whether something is a record of JSON (and no list of it). What is in one is whatever was written
 * there: every field is looked at where it is read.
 */
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export { isRecord };
