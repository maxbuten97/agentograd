/**
 * A lookup table that answers only for its own entries.
 * An object literal also "has" constructor, toString and the rest of Object.prototype, and the
 * names looked up here (tools, error codes, kinds of work) come from other people's computers.
 */
export const lookup = entries => Object.freeze(Object.assign(Object.create(null), entries));
