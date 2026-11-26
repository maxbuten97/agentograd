'use strict';

/**
 * Starting with Windows: a shortcut in the person's own Startup folder — the one Windows lists under
 * "Автозагрузка", where they can see it and switch it off — that starts the keeper in the background
 * when they log on. (How a shortcut is made: keeper/shortcut.js.)
 */

const shortcut = require('./shortcut');

const PLACE = 'Startup';
const LINK_NAME = 'Агентоград.lnk';

/**
 * What the shortcut says.
 * @param {{node: string, script: string, cwd: string, names: string[]}} keeper the node to run, the keeper's
 *        script, the folder of the project, and the programs to keep (none: all)
 * @returns {{target: string, args: string, cwd: string, note: string}}
 */
function shortcutFor({ node, script, cwd, names }) {
  // (a path may hold spaces; a path of Windows cannot hold a quotation mark)
  return { target: node, args: [`"${script}"`, 'start', ...names].join(' '), cwd, note: 'Агентоград: запуск в фоне при входе в Windows' };
}

/**
 * Makes the shortcut (or writes it anew).
 * @param {ReturnType<typeof shortcutFor>} says
 * @returns {{link: string}} where it is
 */
const enable = says => shortcut.write(PLACE, LINK_NAME, says);

/** @returns {{link: string}|null} the shortcut that was removed; null when there was none */
const disable = () => shortcut.remove(PLACE, LINK_NAME);

/** @returns {{link: string, target: string, args: string, cwd: string, window: number, icon: string}|null} the shortcut as it is; null when there is none */
const read = () => shortcut.read(PLACE, LINK_NAME);

module.exports = { shortcutFor, enable, disable, read, LINK_NAME };
