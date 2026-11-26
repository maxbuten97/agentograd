'use strict';

/**
 * Personal codes for collectors. A code says whose reports these are and proves it with a
 * signature made with the relay's own key, so no code has to be stored anywhere:
 *
 *   ag1.<user id, base 36>.<generation>.<signature>
 *
 * A person gets a new generation when they ask for a new code; older codes then stop working.
 */

const crypto = require('crypto');

const PREFIX = 'ag1';

const toBase36 = id => BigInt(id).toString(36);
const fromBase36 = text => [...text].reduce((n, digit) => n * 36n + BigInt(parseInt(digit, 36)), 0n).toString();

/** @param {Buffer} key the relay's signing key */
function createCodes(key) {
  const sign = (userId, generation) => crypto.createHmac('sha256', key).update(`${userId}:${generation}`).digest('base64url').slice(0, 27);

  return {
    /** @param {string} userId Telegram user id (decimal digits) */
    issue(userId, generation) {
      return [PREFIX, toBase36(userId), generation, sign(userId, generation)].join('.');
    },

    /** @returns {{userId: string, generation: number}|null} whose code this is, if the signature is genuine */
    read(code) {
      if (typeof code !== 'string' || code.length > 120) return null;
      const parts = code.split('.');
      // one code, one spelling: no zeros in front of the user id or the generation
      if (parts.length !== 4 || parts[0] !== PREFIX || !/^(0|[1-9a-z][0-9a-z]{0,12})$/.test(parts[1]) || !/^[1-9]\d{0,5}$/.test(parts[2])) return null;
      const userId = fromBase36(parts[1]);
      const generation = Number(parts[2]);
      const expected = Buffer.from(sign(userId, generation));
      const given = Buffer.from(parts[3]);
      if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
      return { userId, generation };
    },
  };
}

module.exports = { createCodes };
