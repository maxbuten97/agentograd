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

/**
 * Whether something is a number one can reckon with: not NaN, not an infinity, and no text that
 * looks like a number. (`Number.isFinite` tells the program the same; said this way, the compiler
 * hears it too, and lets what follows reckon with the value.)
 */
const isNumber = (value: unknown): value is number => Number.isFinite(value);

/** Whether something is a whole number, and one that is held exactly (`Number.isSafeInteger`, said to the compiler too). */
const isWhole = (value: unknown): value is number => Number.isSafeInteger(value);

/**
 * Whether something is one of the things of a set: a word among the words a field may hold.
 * (A set is asked here about a value of no known type. It answers that for anything; only its own
 * type would have it asked about its members alone.)
 */
const isOneOf = <Member>(members: ReadonlySet<Member>, value: unknown): value is Member => (members as ReadonlySet<unknown>).has(value);

export { isRecord, isNumber, isWhole, isOneOf };
