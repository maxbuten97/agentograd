'use strict';

/**
 * Cutting text to a length without breaking it: strings here end up in JSON sent to browsers
 * and to the Telegram Bot API, which refuse half a character.
 */

/** A UTF-16 unit that only means something together with the unit after it. */
const LEADING_HALF = /[\uD800-\uDBFF]$/;

/**
 * @param {string} text
 * @param {number} max the largest length of the result, in UTF-16 units
 * @returns {string} the beginning of `text`, never ending in the first half of a character (an emoji, say)
 */
function cutAt(text, max) {
  // halves without their partner can already be in what was received: they are replaced first
  const whole = text.toWellFormed();
  if (whole.length <= max) return whole;
  const cut = whole.slice(0, max);
  return LEADING_HALF.test(cut) ? cut.slice(0, -1) : cut;
}

module.exports = { cutAt };
