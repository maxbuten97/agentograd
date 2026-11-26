'use strict';

/**
 * The program a computer runs to be seen in a town of Telegram, in both of its forms (collector.js
 * of the project folder, and the single file a relay hands out): what it is started as.
 *
 *   <program> [parameters]        the collector (server/collector.js)
 *   <program> wait-for-letters    a waiter (server/waiter.js): this is how Claude Code starts it, as a hook
 *   <program> hold-a-question     an asker (server/asker.js): started by Claude Code likewise, when an
 *                                 agent asks its person a question with variants
 *
 * A waiter is started in every session and stays for as long as the session idles, so it loads
 * nothing of the collector: each part is asked for only when it is the one to run.
 */

const { WAIT, ASK } = require('./claudeHooks');

/**
 * @param {string[]} argv command-line arguments
 * @param {{defaultServer?: string, program?: string}} [defaults] `program`: the file this program was started
 *        from, when it is a file (it is what a hook has to name to start a waiter); `defaultServer`: set
 *        by the relay when it hands out this program
 */
function run(argv, defaults = {}) {
  if (argv[0] === WAIT) {
    const config = require('./config');
    const { granted } = require('./lettersRule');
    return require('./waiter').main({ lettersDir: config.lettersDir, word: () => granted(config.lettersRule) });
  }
  if (argv[0] === ASK) return require('./asker').main({ lettersDir: require('./config').lettersDir });
  return require('./collector').main(argv, defaults);
}

module.exports = { run };
