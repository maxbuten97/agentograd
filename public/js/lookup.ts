/** What a lookup table answers: for the name of one of its entries what that entry says, for any other name nothing. */
export type Lookup<T> = Readonly<T> & {readonly [name: string]: T[keyof T]|undefined};

/**
 * A lookup table that answers only for its own entries.
 * An object literal also "has" constructor, toString and the rest of Object.prototype, and the
 * names looked up here (tools, error codes, kinds of work) come from other people's computers.
 */
export const lookup = <T extends object>(entries: T): Lookup<T> => Object.freeze(Object.assign(Object.create(null), entries));
