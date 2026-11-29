/**
 * The installer: one .exe that carries the program to another computer, unpacks itself there and
 * runs keeper/setup/setup.cmd. It is made with IExpress, the packer Windows comes with: nothing is
 * brought in to make it. What it holds is the program as keeper/pak.ts names it (code and page: no
 * secrets, no saved data) and, when asked, a Node.js to run it with.
 *
 * What IExpress wants, found by trying:
 *   - its directive file is plain text, and so is every path in it: it is made in a temporary
 *     folder whose name has no letters but Latin ones (the short name of the folder, where Windows
 *     keeps such names), and the finished .exe is handed back from there;
 *   - the command to run after unpacking is named as it is (setup.cmd): through "cmd /c" nothing runs;
 *   - a quiet run (/Q) wants commands of its own, or it never ends: they are the same.
 * The files of an installer lie side by side, without folders: so the program travels as one file (a pak).
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import { pack } from './pak.ts';

const SETUP_DIR = path.join(import.meta.dirname, 'setup');
/**
 * The licences of Node.js, a file for each version (v24.14.1.txt): the text goes wherever its program
 * goes, and it is the text of that very version (the list of what a Node.js is built of changes).
 */
const LICENCES_DIR = path.join(SETUP_DIR, 'node-licence');
/** By which name the licence lies beside node.exe, in the installer and where it is installed. */
const LICENCE = 'NODE-LICENSE.txt';

/** The installer could not be made; the message says why. */
class CannotBuild extends Error {}

/** Which Node.js a program is: its version as it tells it (v24.14.1); null when it tells none. */
function versionOf(node: string): string|null {
  const asked = spawnSync(node, ['-p', 'process.version'], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  const version = String(asked.stdout || '').trim();
  return asked.status === 0 && /^v\d+\.\d+\.\d+(-[\w.]+)?$/.test(version) ? version : null;
}

/**
 * The licence of the Node.js that is to be carried.
 * @param node the program
 * @param licences the folder of the licences
 * @returns the file
 * @throws {CannotBuild} the program is no Node.js, or the text of its licence is not there
 */
function licenceOf(node: string, licences: string): string {
  const version = versionOf(node);
  if (!version) throw new CannotBuild(`Это не Node.js, вложить его в установщик нельзя: ${node}`);
  const file = path.join(licences, `${version}.txt`);
  if (!fs.existsSync(file)) {
    throw new CannotBuild(`Чтобы положить Node.js ${version} внутрь установщика, рядом с ним должен ехать текст его лицензии. Сохраните файл https://raw.githubusercontent.com/nodejs/node/${version}/LICENSE как ${file}`);
  }
  return file;
}

const isPlain = (text: string) => /^[\x20-\x7e]+$/.test(text);

/** A folder by a name IExpress can read: the name it has, or the short one Windows keeps for it; null when neither is plain. */
function plainName(dir: string): string|null {
  if (isPlain(dir)) return dir;
  const asked = spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'for', '%I', 'in', `("${dir}")`, 'do', '@echo', '%~sI'], { encoding: 'utf8', windowsVerbatimArguments: true, windowsHide: true });
  const short = String(asked.stdout || '').trim();
  return short && isPlain(short) && fs.existsSync(short) ? short : null;
}

/** The directive file of IExpress for the files of `staging`, to make `target`. */
function directives(staging: string, files: string[], target: string): string {
  return [
    '[Version]', 'Class=IEXPRESS', 'SEDVersion=3',
    '[Options]', 'PackagePurpose=InstallApp', 'ShowInstallProgramWindow=0', 'HideExtractAnimation=1', 'UseLongFileName=1', 'InsideCompressed=0',
    'CAB_FixedSize=0', 'CAB_ResvCodeSigning=0', 'RebootMode=N',
    'InstallPrompt=%InstallPrompt%', 'DisplayLicense=%DisplayLicense%', 'FinishMessage=%FinishMessage%', 'TargetName=%TargetName%', 'FriendlyName=%FriendlyName%',
    'AppLaunched=%AppLaunched%', 'PostInstallCmd=%PostInstallCmd%', 'AdminQuietInstCmd=%AdminQuietInstCmd%', 'UserQuietInstCmd=%UserQuietInstCmd%', 'SourceFiles=SourceFiles',
    '[Strings]', 'InstallPrompt=', 'DisplayLicense=', 'FinishMessage=', `TargetName=${target}`, 'FriendlyName=Agentograd',
    'AppLaunched=setup.cmd', 'PostInstallCmd=<None>', 'AdminQuietInstCmd=setup.cmd', 'UserQuietInstCmd=setup.cmd',
    ...files.map((name, i) => `FILE${i}="${name}"`),
    '[SourceFiles]', `SourceFiles0=${staging}${path.sep}`,
    '[SourceFiles0]', ...files.map((_, i) => `%FILE${i}%=`), '',
  ].join('\r\n');
}

/** How the setup script names pak.ts in the project, where it is kept a folder below it, and in an installer, where the two lie side by side. */
const PAK_ABOVE = "from '../pak.ts';";
const PAK_BESIDE = "from './pak.ts';";

/**
 * The setup script as it lies in an installer: with pak.ts beside it.
 * @param source the script as the project keeps it (keeper/setup/setup.ts)
 */
function stagedSetup(source: string): string {
  const parts = source.split(PAK_ABOVE);
  if (parts.length !== 2) throw new Error(`the setup script is expected to name pak.ts once, as: ${PAK_ABOVE}`);
  return parts.join(PAK_BESIDE);
}

/**
 * Makes the installer.
 * @param what.root the folder of the project
 * @param what.node a node.exe to carry inside (the licence of its version has to be among
 *        `licences`); null: the computer the installer is run on has to have a Node.js of its own
 * @param what.tmp where the temporary folder of the making is made
 * @param what.licences the folder of the licences of Node.js
 * @returns the .exe
 * @throws {CannotBuild}
 */
function build({ root, node = null, tmp = os.tmpdir(), licences = LICENCES_DIR }: { root: string; node?: string|null; tmp?: string; licences?: string }): Buffer {
  if (process.platform !== 'win32') throw new CannotBuild('Установщик собирается только в Windows: его делает IExpress, который в неё входит.');
  const iexpress = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'iexpress.exe');
  if (!fs.existsSync(iexpress)) throw new CannotBuild(`В этой Windows нет IExpress (${iexpress}).`);
  /** the Node.js that is carried inside, with the licence that goes wherever it goes; null: none is carried */
  const carried = node ? { node, licence: licenceOf(node, licences) } : null;
  const base = plainName(tmp);
  if (!base) throw new CannotBuild(`IExpress читает только пути из латинских букв, а временная папка называется иначе: ${tmp}. Задайте переменной TEMP папку с простым именем.`);

  const work = fs.mkdtempSync(path.join(base, 'agentograd-setup-'));
  try {
    const staging = path.join(work, 'files');
    fs.mkdirSync(staging);
    fs.writeFileSync(path.join(staging, 'app.pak'), pack(root));
    fs.copyFileSync(path.join(import.meta.dirname, 'pak.ts'), path.join(staging, 'pak.ts'));
    fs.writeFileSync(path.join(staging, 'setup.ts'), stagedSetup(fs.readFileSync(path.join(SETUP_DIR, 'setup.ts'), 'utf8')));
    // (the two are ES modules, like the files of the program: said beside them, as the program's own package.json says it)
    fs.writeFileSync(path.join(staging, 'package.json'), `${JSON.stringify({ type: 'module' })}\n`);
    // (a command file of Windows wants its lines ended the way Windows ends them, however this project keeps it)
    fs.writeFileSync(path.join(staging, 'setup.cmd'), fs.readFileSync(path.join(SETUP_DIR, 'setup.cmd'), 'utf8').replace(/\r?\n/g, '\r\n'));
    if (carried) {
      fs.copyFileSync(carried.node, path.join(staging, 'node.exe'));
      fs.copyFileSync(carried.licence, path.join(staging, LICENCE));
    }
    const files = fs.readdirSync(staging).sort();
    const target = path.join(work, 'setup.exe');
    const sed = path.join(work, 'setup.sed');
    fs.writeFileSync(sed, directives(staging, files, target), 'latin1');
    const run = spawnSync(iexpress, ['/N', '/Q', '/M', sed], { cwd: work, windowsHide: true, timeout: 10 * 60e3 });
    if (run.error || run.status !== 0 || !fs.existsSync(target)) {
      throw new CannotBuild(`IExpress не собрал установщик (${run.error ? run.error.message : `код ${run.status}`}).`);
    }
    return fs.readFileSync(target);
  } finally {
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

export { build, directives, stagedSetup, CannotBuild, LICENCES_DIR, LICENCE };
