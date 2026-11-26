'use strict';

/**
 * The questions agents put to their people through the bot. An agent asks with variants to choose
 * from (and several things at once, sometimes); its computer holds the question for Telegram
 * (server/asker.js) while the window of the session shows it too, and the first answer is the
 * answer. Here is what the bot has to remember of such a question while it is open: what was chosen
 * so far, and which of its messages shows which part of it.
 *
 * An answer is, to each thing asked, the name of the variant chosen, the names of several (where
 * several may be chosen), or words of the person's own.
 *
 * Held in memory only. A relay that is started anew has none; the notifier has then forgotten what
 * it announced as well, and announces the questions that still wait again.
 */

const crypto = require('crypto');

/** A question nobody has answered for this long is not waited for any more (its asker holds it no longer: server/asker.js). */
const KEEP_MS = 24 * 3600e3;
/** So many questions are remembered at once: the oldest go first. */
const OPEN_MAX = 200;
/** An answer of the person's own words may be this long (server/asker.js takes no longer one). */
const OWN_MAX = 2000;

/**
 * @typedef {object} Ask
 * @property {string} short what the buttons of the question name it by
 * @property {string} userId
 * @property {string} agent the session that asks
 * @property {string} key what its computer knows the question by
 * @property {string} name what the agent is called to the person
 * @property {Array<{question: string, header: string|null, multiSelect: boolean, options: Array<{label: string, description: string|null}>}>} items
 * @property {(string|null)[]} answers the answer to each thing asked, as far as given
 * @property {Set<number>[]} picked the variants marked so far, where several may be chosen
 * @property {Map<number, number>} messages message of the bot -> the thing asked it shows
 * @property {number} at
 */

/** @param {{clock?: () => number, keepMs?: number}} [options] */
function createAsks({ clock = Date.now, keepMs = KEEP_MS } = {}) {
  /** @type {Map<string, Ask>} */
  const open = new Map();
  const fresh = ask => clock() - ask.at < keepMs;

  return {
    /**
     * A question is put to a person. The same question put again (the relay's notifier has forgotten
     * that it was announced) takes the place of what was open of it.
     * @returns {Ask}
     */
    put(userId, { agent, key, name, items }) {
      for (const ask of [...open.values()]) if (!fresh(ask) || (ask.userId === userId && ask.agent === agent && ask.key === key)) open.delete(ask.short);
      while (open.size >= OPEN_MAX) open.delete(open.keys().next().value);
      const ask = {
        short: crypto.randomBytes(6).toString('base64url'), userId, agent, key, name, items,
        answers: items.map(() => null), picked: items.map(() => new Set()), messages: new Map(), at: clock(),
      };
      open.set(ask.short, ask);
      return ask;
    },

    /** @returns {Ask|null} the open question of this person that a button names */
    of(userId, short) {
      const ask = open.get(short);
      if (!ask || ask.userId !== userId) return null;
      if (fresh(ask)) return ask;
      open.delete(short);
      return null;
    },

    /** A message of the bot shows a part of a question: whoever answers that message answers that part. */
    shown(ask, messageId, item) {
      if (this.isOpen(ask) && Number.isSafeInteger(messageId)) ask.messages.set(messageId, item);
    },

    /** @returns {{ask: Ask, item: number}|null} the part of an open question a message of the bot shows */
    byMessage(userId, messageId) {
      for (const ask of open.values()) {
        if (ask.userId === userId && ask.messages.has(messageId) && fresh(ask)) return { ask, item: ask.messages.get(messageId) };
      }
      return null;
    },

    /** @returns {Ask|null} the open question of this person that the computer of an agent knows by this key */
    held(userId, agent, key) {
      for (const ask of open.values()) if (ask.userId === userId && ask.agent === agent && ask.key === key) return ask;
      return null;
    },

    /** Whether a question is open still (one that was closed is not to be shown, nor answered). */
    isOpen: ask => open.get(ask.short) === ask,

    /** The question is answered, or given up: it is open no more. */
    close(ask) {
      open.delete(ask.short);
    },

    forget(userId) {
      for (const ask of [...open.values()]) if (ask.userId === userId) open.delete(ask.short);
    },
  };
}

const partOf = (ask, item) => (Number.isSafeInteger(item) && item >= 0 && item < ask.items.length ? ask.items[item] : null);

/**
 * A variant is chosen where one may be: that is the answer to that part.
 * @returns {boolean} whether it was a variant of a part that takes one
 */
function choose(ask, item, option) {
  const part = partOf(ask, item);
  if (!part || part.multiSelect || !part.options[option]) return false;
  ask.answers[item] = part.options[option].label;
  return true;
}

/**
 * A variant is marked, or unmarked, where several may be chosen.
 * @returns {boolean} whether it was a variant of such a part (one that is not answered yet)
 */
function toggle(ask, item, option) {
  const part = partOf(ask, item);
  if (!part || !part.multiSelect || !part.options[option] || ask.answers[item] !== null) return false;
  if (!ask.picked[item].delete(option)) ask.picked[item].add(option);
  return true;
}

/**
 * The marking is done: the variants marked, in the order they were offered, are the answer.
 * @returns {boolean} whether something was marked (nothing marked is no answer)
 */
function settle(ask, item) {
  const part = partOf(ask, item);
  if (!part || !part.multiSelect || !ask.picked[item].size) return false;
  ask.answers[item] = part.options.filter((option, index) => ask.picked[item].has(index)).map(option => option.label).join(', ');
  return true;
}

/**
 * The person answers a part in words of their own.
 * @returns {boolean} whether those are words that can be an answer
 */
function own(ask, item, text) {
  const words = typeof text === 'string' ? text.trim() : '';
  if (!partOf(ask, item) || !words || words.length > OWN_MAX) return false;
  ask.answers[item] = words;
  return true;
}

/** Whether every part of the question has its answer. */
const complete = ask => ask.answers.every(answer => answer !== null);

module.exports = { createAsks, choose, toggle, settle, own, complete, OWN_MAX };
