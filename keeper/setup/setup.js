/**
 * Агентоград: what the installer does on the computer it is started on, once it has unpacked itself
 * into a temporary folder (setup.cmd beside this file starts it, with a Node.js it has found).
 *
 *   - the program is put into the person's own programs: %LOCALAPPDATA%\Programs\Agentograd. No
 *     administrator rights are needed, and nothing outside that folder is written here;
 *   - an earlier installation is stopped first, and its parts are put there anew. What its programs
 *     have saved (data/) and its secrets (.env) are no parts of the program: they stay as they are;
 *   - a Node.js that came inside the installer is put beside the program, and runs it from then on;
 *   - then the program sets itself up (keeper.js install): shortcuts, starting with Windows, and
 *     the town in a window of its own.
 *
 * Beside this file the installer has put: app.pak (the program), pak.js (how to open it) and, when
 * it carries a Node.js of its own, node.exe with its licence.
 */

import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
// (in the project this file is kept a folder below pak.js; an installer puts the two side by side, and
// in its copy of this file names pak.js as the file beside it: keeper/installer.js `stagedSetup`)
import { PARTS, unpack } from '../pak.js';

const FOLDER = 'Agentograd';
/** The oldest Node.js the program runs on: it reads its file of secrets the way Node itself does, which came with that one. */
const NODE_MIN = [20, 12];
const LICENCE = 'NODE-LICENSE.txt';

function fail(why) {
  console.error(why);
  process.exit(1);
}

function main() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < NODE_MIN[0] || (major === NODE_MIN[0] && minor < NODE_MIN[1])) {
    fail(`Агентограду нужен Node.js ${NODE_MIN.join('.')} или новее, а на этом компьютере ${process.versions.node}. Обновите его с https://nodejs.org и запустите установку ещё раз.`);
  }
  if (process.platform !== 'win32' || !process.env.LOCALAPPDATA) fail('Этот установщик рассчитан на Windows.');

  const target = path.join(process.env.LOCALAPPDATA, 'Programs', FOLDER);
  const keeper = path.join(target, 'keeper.js');
  const carried = path.join(import.meta.dirname, 'node.exe');
  const node = fs.existsSync(carried) ? path.join(target, 'node.exe') : process.execPath;
  console.log(`Агентоград: ставлю в ${target}`);

  // an earlier installation: what it runs is stopped before its files are written anew
  if (fs.existsSync(keeper)) spawnSync(process.execPath, [keeper, 'stop'], { cwd: target, stdio: 'ignore' });
  fs.mkdirSync(target, { recursive: true });
  for (const part of PARTS) fs.rmSync(path.join(target, part), { recursive: true, force: true });
  const files = unpack(fs.readFileSync(path.join(import.meta.dirname, 'app.pak')), target);
  if (fs.existsSync(carried)) {
    fs.copyFileSync(carried, node);
    fs.copyFileSync(path.join(import.meta.dirname, LICENCE), path.join(target, LICENCE));
  }
  // how the person takes it off this computer again: a file to open, in the folder of the program
  fs.writeFileSync(path.join(target, 'uninstall.cmd'), [
    '@echo off',
    'chcp 65001 >nul',
    'title Агентоград',
    `"${node}" "%~dp0keeper.js" uninstall`,
    'echo.',
    'pause',
    '',
  ].join('\r\n'));
  console.log(`Файлов программы: ${files.length}. Настраиваю её на этом компьютере.`);

  const set = spawnSync(node, [keeper, 'install'], { cwd: target, stdio: 'inherit' });
  if (set.error || set.status !== 0) fail(`Программа на месте, но настроить её не получилось${set.error ? `: ${set.error.message}` : ''}. Попробовать ещё раз: "${node}" "${keeper}" install`);
  console.log(`Убрать Агентоград с компьютера: ${path.join(target, 'uninstall.cmd')}`);
}

main();
