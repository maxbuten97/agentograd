/**
 * Starting with Windows: a shortcut in the person's own Startup folder — the one Windows lists under
 * "Автозагрузка", where they can see it and switch it off — that starts the keeper in the background
 * when they log on. (How a shortcut is made: keeper/shortcut.ts.)
 */

import * as shortcut from './shortcut.ts';

const PLACE = 'Startup';
const LINK_NAME = 'Агентоград.lnk';

/**
 * What the shortcut says.
 * @param keeper the node to run, the keeper's
 *        script, the folder of the project, and the programs to keep (none: all)
 */
function shortcutFor({ node, script, cwd, names }: {node: string, script: string, cwd: string, names: string[]}): {target: string, args: string, cwd: string, note: string} {
  // (a path may hold spaces; a path of Windows cannot hold a quotation mark)
  return { target: node, args: [`"${script}"`, 'start', ...names].join(' '), cwd, note: 'Агентоград: запуск в фоне при входе в Windows' };
}

/**
 * Makes the shortcut (or writes it anew).
 * @returns where it is
 */
const enable = (says: ReturnType<typeof shortcutFor>): {link: string} => shortcut.write(PLACE, LINK_NAME, says);

/** @returns the shortcut that was removed; null when there was none */
const disable = (): {link: string}|null => shortcut.remove(PLACE, LINK_NAME);

/** @returns the shortcut as it is; null when there is none */
const read = (): {link: string, target: string, args: string, cwd: string, window: number, icon: string}|null => shortcut.read(PLACE, LINK_NAME);

export { shortcutFor, enable, disable, read, LINK_NAME };
