/**
 * What arrives at the other end of a wire: the value after a trip through JSON, exactly as the body
 * of a request makes it (no `undefined`, no functions, no prototypes).
 *
 * (The kit is kept outside test/: the test runner takes every file of that folder for a test.)
 *
 * @returns of any type, as whatever `JSON.parse` gives: at that end nothing is known of it yet
 */
const wire = (value: unknown) => JSON.parse(JSON.stringify(value));

export { wire };
