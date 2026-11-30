/**
 * Personal codes for collectors. A code says whose reports these are and proves it with a
 * signature made with the relay's own key, so no code has to be stored anywhere:
 *
 *   ag1.<user id, base 36>.<generation>.<signature>
 *
 * A person gets a new generation when they ask for a new code; older codes then stop working.
 * Which generation is theirs now is kept with the person (relay/store.ts), and is never a number
 * they have had before: not after they have removed themself and come back, either.
 */

import crypto from 'crypto';
import { isWhole } from '../server/record.ts';

const PREFIX = 'ag1';

/** What can be a generation: a whole number from 1 on, as far as a number of JavaScript tells such apart. */
const isGeneration = (value: unknown): value is number => isWhole(value) && value >= 1;

const toBase36 = (id: string) => BigInt(id).toString(36);
const fromBase36 = (text: string) => [...text].reduce((n, digit) => n * 36n + BigInt(parseInt(digit, 36)), 0n).toString();

/** @param key the relay's signing key */
function createCodes(key: Buffer) {
  const sign = (userId: string, generation: number) => crypto.createHmac('sha256', key).update(`${userId}:${generation}`).digest('base64url').slice(0, 27);

  return {
    /** @param userId Telegram user id (decimal digits) */
    issue(userId: string, generation: number) {
      return [PREFIX, toBase36(userId), generation, sign(userId, generation)].join('.');
    },

    /** @returns whose code this is, if the signature is genuine */
    read(code: unknown): {userId: string, generation: number}|null {
      if (typeof code !== 'string' || code.length > 120) return null;
      const parts = code.split('.');
      // one code, one spelling: no zeros in front of the user id or the generation
      if (parts.length !== 4 || parts[0] !== PREFIX || !/^(0|[1-9a-z][0-9a-z]{0,12})$/.test(parts[1]) || !/^[1-9]\d{0,15}$/.test(parts[2])) return null;
      const userId = fromBase36(parts[1]);
      const generation = Number(parts[2]);
      // (and none that a number does not hold exactly: its digits would be one more spelling of the number it is read as)
      if (!isGeneration(generation)) return null;
      const expected = Buffer.from(sign(userId, generation));
      const given = Buffer.from(parts[3]);
      if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
      return { userId, generation };
    },
  };
}

export { createCodes, isGeneration };
