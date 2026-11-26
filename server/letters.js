'use strict';

/**
 * Letters on this computer, on or off: the one place that makes the hooks of Claude Code and the
 * letterbox agree with what the person chose. Whoever changes the choice (the collector at its
 * start, the settings window of the town, the uninstaller) calls this and nothing else.
 *
 *   on    the hooks are in the settings of Claude Code, and the box is open: sessions that are
 *         opened from now on, or end a turn, get a waiter;
 *   off   the box is closed (the waiters leave) and the hooks are taken out.
 *
 * And how much a letter stands for: by itself a question or a task, and the person's own word — their
 * consent, their answer to what the agent asked — only where they said so (`setOwnWord`: their rule
 * among the rules of Claude Code, server/lettersRule.js). That word is given by the person and by
 * nobody for them: turning letters on does not give it, and turning them off takes it back.
 *
 * And whether the questions an agent asks with variants to choose from are held for Telegram as well
 * (`questions`: one hook more, server/asker.js): a part of the letters, on only while they are.
 */

const config = require('./config');
const { install, remove, installed, HooksError } = require('./claudeHooks');
const { letterboxAt } = require('./letterbox');
const { grant, withdraw, granted } = require('./lettersRule');

/**
 * @typedef {object} Place
 * @property {string} claudeSettings the settings file of Claude Code
 * @property {string} claudeRule the file of the person's rule about letters, among their rules of Claude Code
 * @property {string} lettersDir the folder of the letterbox
 * @property {string} node the node that runs Агентоград
 * @property {string|null} program the file of the program a hook starts as a waiter; null when it runs from no file
 */

/**
 * Where letters are turned on and off on this computer. Said here and nowhere else: the collector,
 * the settings window and the uninstaller all mean the same places by it, and a place that is added
 * is added for all of them at once.
 * @param {string|null} program the file of the program a hook is to start as a waiter (the collector of
 *        whoever asks); null when it runs from no file
 * @returns {Place}
 */
function placeOf(program) {
  return { claudeSettings: config.claudeSettings, claudeRule: config.lettersRule, lettersDir: config.lettersDir, node: process.execPath, program };
}

/**
 * @param {boolean} on
 * @param {Place} place
 * @param {{questions?: boolean}} [also] `questions`: the agents' questions are held for Telegram as well
 * @throws {HooksError} when the settings of Claude Code cannot be read or changed
 */
function setLetters(on, { claudeSettings, claudeRule, lettersDir, node, program }, { questions = false } = {}) {
  const box = letterboxAt(lettersDir);
  if (!on) {
    box.close();
    // The person's word goes first, and with the letters it was given to: no rule about letters is
    // left among their rules on a computer that takes none.
    withdraw(claudeRule);
    remove(claudeSettings);
    return;
  }
  if (!program) {
    throw new HooksError('Сообщения агентам включаются только у сборщика, запущенного из файла: хуку Claude Code нужно знать, что запускать. '
      + 'Сохраните сборщик (адрес тот же, что в команде подключения) как collector.js и запустите: node collector.js --letters');
  }
  install(claudeSettings, { node, program }, { questions });
  box.open();
}

/**
 * Whether a letter is the person's own word: their rule is put among their rules of Claude Code, or
 * taken away. Asked for by the person (the switch of the settings window, a parameter of the
 * collector), and done at no other time.
 * @param {boolean} on
 * @param {Place} place
 * @throws {HooksError} when the file of the rule cannot be written or removed, or is somebody else's
 */
function setOwnWord(on, { claudeRule }) {
  if (on) grant(claudeRule);
  else withdraw(claudeRule);
}

/**
 * @param {Place} place
 * @param {{questions?: boolean}} [also] as the person has it: with the hook for the agents' questions, or without
 * @returns {{on: boolean, trouble: string|null, ownWord: boolean}} whether sessions of this computer get waiters
 *          now (and askers, where questions are wanted: the hooks are in as they would be put in now);
 *          `trouble`: why that cannot be told (the settings file of Claude Code cannot be read);
 *          `ownWord`: whether a letter is the person's own word (their rule is in place)
 */
function lettersNow({ claudeSettings, claudeRule, lettersDir, node, program }, { questions = false } = {}) {
  const ownWord = granted(claudeRule) !== null;
  try {
    // (the settings are looked into first: that they cannot be read is to be said whatever else holds)
    const hooked = Boolean(program) && installed(claudeSettings, { node, program }, { questions });
    return { on: hooked && letterboxAt(lettersDir).isOpen(), trouble: null, ownWord };
  } catch (err) {
    if (!(err instanceof HooksError)) throw err;
    return { on: false, trouble: err.message, ownWord };
  }
}

module.exports = { placeOf, setLetters, setOwnWord, lettersNow, HooksError };
