/**
 * Shortcuts of Windows in the person's own folders: the Startup folder, the desktop, the Start menu.
 * No administrator rights are needed, and nothing outside those folders is touched.
 *
 * A shortcut is made, read and removed by PowerShell (it is a COM object of Windows; Node has no way
 * to write one). What goes into it is handed over in environment variables, never as text of the
 * command, so no path can be taken for a part of the script.
 *
 * Which folder a place is, Windows says: by the profile this program runs in, and nothing here can
 * name another. (The tests run in a profile of their own.)
 */

import { runScript } from './powershell.ts';

/** The places a shortcut can be put in, as Windows names them, and what each is called when a profile has none. */
const PLACES = {
  Startup: 'папки автозагрузки',
  DesktopDirectory: 'папки рабочего стола',
  Programs: 'папки программ меню «Пуск»',
};

/** How the window of what a shortcut starts is opened: minimized (a console program's window closes within a moment). */
const MINIMIZED = 7;

/** Shortcuts are arranged for Windows only. */
class Unsupported extends Error {}

/** Windows did not let the shortcut be made, read or removed; the message says why. */
class Failed extends Error {}

/** What a script says first when it could not do its work; what follows is why. */
const TROUBLE = 'AGENTOGRAD-TROUBLE: ';

/**
 * A script of PowerShell around its `body`: where the shortcut is, and what to do when something
 * goes wrong (say why in plain words: PowerShell's own account of an error comes serialized when
 * nobody is looking at a console).
 */
const script = (body: string[]) => [
  "$ErrorActionPreference = 'Stop'",
  "$ProgressPreference = 'SilentlyContinue'",
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
  'try {',
  '  $dir = [Environment]::GetFolderPath($env:AGENTOGRAD_LINK_PLACE)',
  // (a profile without that folder: Windows answers with an empty name)
  '  if (-not $dir) { throw $env:AGENTOGRAD_LINK_NO_FOLDER }',
  '  $link = Join-Path $dir $env:AGENTOGRAD_LINK_NAME',
  ...body.map(line => `  ${line}`),
  '} catch {',
  `  [Console]::Error.Write('${TROUBLE}' + $_.Exception.Message)`,
  '  exit 1',
  '}',
];

const SCRIPTS = {
  write: script([
    '$shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($link)',
    '$shortcut.TargetPath = $env:AGENTOGRAD_LINK_TARGET',
    '$shortcut.Arguments = $env:AGENTOGRAD_LINK_ARGS',
    '$shortcut.WorkingDirectory = $env:AGENTOGRAD_LINK_CWD',
    '$shortcut.WindowStyle = [int]$env:AGENTOGRAD_LINK_WINDOW',
    '$shortcut.Description = $env:AGENTOGRAD_LINK_NOTE',
    'if ($env:AGENTOGRAD_LINK_ICON) { $shortcut.IconLocation = $env:AGENTOGRAD_LINK_ICON }',
    '$shortcut.Save()',
    '[Console]::Out.Write((@{ link = $link } | ConvertTo-Json -Compress))',
  ]),
  read: script([
    'if (Test-Path -LiteralPath $link) {',
    '  $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($link)',
    '  [Console]::Out.Write((@{ link = $link; target = $shortcut.TargetPath; args = $shortcut.Arguments; cwd = $shortcut.WorkingDirectory; window = $shortcut.WindowStyle; icon = $shortcut.IconLocation } | ConvertTo-Json -Compress))',
    "} else { [Console]::Out.Write('null') }",
  ]),
  remove: script([
    "if (Test-Path -LiteralPath $link) { Remove-Item -LiteralPath $link; [Console]::Out.Write((@{ link = $link } | ConvertTo-Json -Compress)) } else { [Console]::Out.Write('null') }",
  ]),
};

/** What each of the scripts above answers: it writes it as JSON, and it is taken as it was written. */
interface Answers {
  /** where the shortcut is */
  write: {link: string};
  /** the shortcut as it is; null when there is none */
  read: {link: string, target: string, args: string, cwd: string, window: number, icon: string}|null;
  /** the shortcut that was removed; null when there was none */
  remove: {link: string}|null;
}

/**
 * Runs one of the scripts above for the shortcut `name` of a place.
 * @param name the file name of the shortcut
 * @param values what else the script is handed
 * @returns what the script answered
 */
function powershell<What extends keyof typeof SCRIPTS>(what: What, place: keyof typeof PLACES, name: string, values: Record<string, string> = {}): Answers[What] {
  if (process.platform !== 'win32') throw new Unsupported('Ярлыки и автозапуск устроены только для Windows. На других системах запускайте «node keeper.ts start» своими средствами (launchd, systemd).');
  if (!Object.prototype.hasOwnProperty.call(PLACES, place)) throw new TypeError(`no such place for a shortcut: ${place}`);
  const env = {
    ...process.env,
    AGENTOGRAD_LINK_PLACE: place,
    AGENTOGRAD_LINK_NO_FOLDER: `у этого пользователя Windows нет ${PLACES[place]}`,
    AGENTOGRAD_LINK_NAME: name,
    ...values,
  };
  const run = runScript(SCRIPTS[what], { env });
  if (run.error) throw new Failed(`не удалось запустить PowerShell (${run.error.message})`);
  if (run.status !== 0) {
    const said = String(run.stderr).split(TROUBLE)[1];
    throw new Failed(said ? said.split(/\r?\n/)[0].trim().replace(/\.$/, '') : `PowerShell завершился с кодом ${run.status}`);
  }
  return JSON.parse(run.stdout);
}

/**
 * Makes a shortcut (or writes it anew).
 * @param name its file name
 * @param says what it starts, with
 *        what, in which folder; its note (kept short: one of more than 260 characters spoils what else the
 *        shortcut says); and its icon as "<file>,<number of the picture in it>", when it has one of its own
 * @returns where it is
 */
function write(place: keyof typeof PLACES, name: string, says: {target: string, args: string, cwd: string, note: string, icon?: string}): {link: string} {
  return powershell('write', place, name, {
    AGENTOGRAD_LINK_TARGET: says.target,
    AGENTOGRAD_LINK_ARGS: says.args,
    AGENTOGRAD_LINK_CWD: says.cwd,
    AGENTOGRAD_LINK_NOTE: says.note,
    AGENTOGRAD_LINK_ICON: says.icon || '',
    AGENTOGRAD_LINK_WINDOW: String(MINIMIZED),
  });
}

/**
 * @param name its file name
 * @returns the shortcut as it is; null when there is none
 */
const read = (place: keyof typeof PLACES, name: string): {link: string, target: string, args: string, cwd: string, window: number, icon: string}|null => powershell('read', place, name);

/**
 * @param name its file name
 * @returns the shortcut that was removed; null when there was none
 */
const remove = (place: keyof typeof PLACES, name: string): {link: string}|null => powershell('remove', place, name);

export { PLACES, MINIMIZED, Unsupported, Failed, write, read, remove };
