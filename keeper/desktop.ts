/**
 * The town as a program of the computer: a shortcut «Агентоград» on the desktop and one in the Start
 * menu, each with the town's emblem. Opening one shows the town in a window of its own, and starts
 * it first when it is not running (`node keeper.ts open`). (How a shortcut is made: keeper/shortcut.ts.)
 */

import * as shortcut from './shortcut.ts';

/** Where the shortcuts are put, and what each place is called to a person. */
const PLACES = { DesktopDirectory: 'на рабочем столе', Programs: 'в меню «Пуск»' };
const LINK_NAME = 'Агентоград.lnk';

/**
 * What each of the shortcuts says.
 * @param keeper the node to run, the keeper's
 *        script, the folder of the project, and the file of the emblem (an .ico)
 */
function shortcutFor({ node, script, cwd, icon }: {node: string, script: string, cwd: string, icon: string}): {target: string, args: string, cwd: string, note: string, icon: string} {
  // (the first picture of the file: an .ico holds one picture, in several sizes)
  return { target: node, args: `"${script}" open`, cwd, note: 'Агентоград: городок, в котором видно, чем заняты агенты', icon: `${icon},0` };
}

/**
 * Makes the shortcuts (or writes them anew).
 * @returns where they are
 */
const enable = (says: ReturnType<typeof shortcutFor>): Array<{place: string, link: string}> => Object.keys(PLACES).map((place: keyof typeof PLACES) => ({ place: PLACES[place], ...shortcut.write(place, LINK_NAME, says) }));

/** @returns the shortcuts that were removed: none when there were none */
const disable = (): Array<{place: string, link: string}> => Object.keys(PLACES).flatMap((place: keyof typeof PLACES) => {
  const removed = shortcut.remove(place, LINK_NAME);
  return removed ? [{ place: PLACES[place], ...removed }] : [];
});

/** @returns the shortcuts that are there */
const read = (): Array<{place: string, link: string, target: string, args: string, cwd: string, window: number, icon: string}> => Object.keys(PLACES).flatMap((place: keyof typeof PLACES) => {
  const found = shortcut.read(place, LINK_NAME);
  return found ? [{ place: PLACES[place], ...found }] : [];
});

export { shortcutFor, enable, disable, read, LINK_NAME };
