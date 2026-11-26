'use strict';

/**
 * The town as a program of the computer: a shortcut «Агентоград» on the desktop and one in the Start
 * menu, each with the town's emblem. Opening one shows the town in a window of its own, and starts
 * it first when it is not running (`node keeper.js open`). (How a shortcut is made: keeper/shortcut.js.)
 */

const shortcut = require('./shortcut');

/** Where the shortcuts are put, and what each place is called to a person. */
const PLACES = { DesktopDirectory: 'на рабочем столе', Programs: 'в меню «Пуск»' };
const LINK_NAME = 'Агентоград.lnk';

/**
 * What each of the shortcuts says.
 * @param {{node: string, script: string, cwd: string, icon: string}} keeper the node to run, the keeper's
 *        script, the folder of the project, and the file of the emblem (an .ico)
 * @returns {{target: string, args: string, cwd: string, note: string, icon: string}}
 */
function shortcutFor({ node, script, cwd, icon }) {
  // (the first picture of the file: an .ico holds one picture, in several sizes)
  return { target: node, args: `"${script}" open`, cwd, note: 'Агентоград: городок, в котором видно, чем заняты агенты', icon: `${icon},0` };
}

/**
 * Makes the shortcuts (or writes them anew).
 * @param {ReturnType<typeof shortcutFor>} says
 * @returns {Array<{place: string, link: string}>} where they are
 */
const enable = says => Object.keys(PLACES).map(/** @param {keyof typeof PLACES} place */ place => ({ place: PLACES[place], ...shortcut.write(place, LINK_NAME, says) }));

/** @returns {Array<{place: string, link: string}>} the shortcuts that were removed: none when there were none */
const disable = () => Object.keys(PLACES).flatMap(/** @param {keyof typeof PLACES} place */ place => {
  const removed = shortcut.remove(place, LINK_NAME);
  return removed ? [{ place: PLACES[place], ...removed }] : [];
});

/** @returns {Array<{place: string, link: string, target: string, args: string, cwd: string, window: number, icon: string}>} the shortcuts that are there */
const read = () => Object.keys(PLACES).flatMap(/** @param {keyof typeof PLACES} place */ place => {
  const found = shortcut.read(place, LINK_NAME);
  return found ? [{ place: PLACES[place], ...found }] : [];
});

module.exports = { shortcutFor, enable, disable, read, LINK_NAME };
