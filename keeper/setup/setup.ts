/**
 * Агентоград: what the installer does on the computer it is started on, once it has unpacked itself
 * into a temporary folder (setup.cmd beside this file starts it, with a Node.js it has found, and
 * has made sure that Node.js is one that runs the program: this file is the program's first).
 *
 *   - the program is put into the person's own programs: %LOCALAPPDATA%\Programs\Agentograd. No
 *     administrator rights are needed, and nothing outside that folder is written here;
 *   - an earlier installation is stopped first, and its parts are put there anew — whatever they were
 *     called in its version (EARLIER). What its programs have saved (data/) and its secrets (.env)
 *     are no parts of the program: they stay as they are;
 *   - a Node.js that came inside the installer is put beside the program, and runs it from then on;
 *   - then the program sets itself up (keeper.ts install): shortcuts, starting with Windows, and
 *     the town in a window of its own.
 *
 * Beside this file the installer has put: app.pak (the program), pak.ts (how to open it) and, when
 * it carries a Node.js of its own, node.exe with its licence.
 */

import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
// (in the project this file is kept a folder below pak.ts; an installer puts the two side by side, and
// in its copy of this file names pak.ts as the file beside it: keeper/installer.ts `stagedSetup`)
import { PARTS, unpack } from '../pak.ts';

const FOLDER = 'Agentograd';
const LICENCE = 'NODE-LICENSE.txt';
/** The keeper of the program, by the name of its file. */
const KEEPER = 'keeper.ts';
/**
 * What an installation made by an earlier version has that this one does not call so: until 2.0 the
 * program was JavaScript, and its own files at the top of its folder were called accordingly (the
 * folders among its parts are called as they were). The keeper of such an installation is the first of them.
 */
const EARLIER = ['keeper.js', 'server.js', 'relay.js', 'tunnel.js', 'collector.js'];

function fail(why: string): never {
  console.error(why);
  process.exit(1);
}

function main() {
  if (process.platform !== 'win32' || !process.env.LOCALAPPDATA) fail('Этот установщик рассчитан на Windows.');

  const target = path.join(process.env.LOCALAPPDATA, 'Programs', FOLDER);
  const keeper = path.join(target, KEEPER);
  const carried = path.join(import.meta.dirname, 'node.exe');
  const node = fs.existsSync(carried) ? path.join(target, 'node.exe') : process.execPath;
  console.log(`Агентоград: ставлю в ${target}`);

  // an earlier installation: what it runs is stopped before its files are written anew (by its own
  // keeper, as it is called there: it knows what it has started)
  for (const name of [KEEPER, EARLIER[0]]) {
    if (fs.existsSync(path.join(target, name))) spawnSync(process.execPath, [path.join(target, name), 'stop'], { cwd: target, stdio: 'ignore' });
  }
  fs.mkdirSync(target, { recursive: true });
  for (const part of [...PARTS, ...EARLIER]) fs.rmSync(path.join(target, part), { recursive: true, force: true });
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
    `"${node}" "%~dp0${KEEPER}" uninstall`,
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
