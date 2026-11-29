/**
 * Starts a program that is to go on when whoever started it is gone.
 *
 * Elsewhere than on Windows a child that is started detached is that already. On Windows it is not
 * enough: a program started from an application (a terminal that came from the Store, an editor, an
 * agent's shell) runs in that application's *job*, and so does everything it starts, detached or
 * not. When the application is closed or updated, Windows ends the whole job at once and without a
 * word. So here Windows itself is asked to start the program (WMI: Win32_Process.Create): it then
 * belongs to nobody's job, and gets the environment it is handed here, variable by variable.
 *
 * Where Windows will not do that (PowerShell cannot be started, the service is switched off, a rule
 * of the organization forbids it), the program is started as a child after all, and whoever asked is
 * told which of the two it is, and why.
 */

import { spawn } from 'child_process';
import { runScript } from './powershell.ts';

/**
 * Asks Windows to start a command line in a folder, without a window, with the environment it is
 * told. What to start is read from the standard input, as JSON: `line`, `folder`, and `env` as the
 * list of "NAME=value" that Windows takes.
 */
const SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$ProgressPreference = 'SilentlyContinue'",
  '$asked = [Console]::In.ReadToEnd() | ConvertFrom-Json',
  '$how = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0; EnvironmentVariables = [string[]]$asked.env }',
  '$made = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = [string]$asked.line; CurrentDirectory = [string]$asked.folder; ProcessStartupInformation = $how }',
  '[Console]::Out.Write((@{ returned = [int]$made.ReturnValue; pid = [int]$made.ProcessId } | ConvertTo-Json -Compress))',
];

/**
 * A word of a command line, in quotes, as the programs of Windows take such a line apart: a
 * quotation mark in it is escaped, and the backslashes before one (or before the closing mark) are
 * doubled, for a single one there would make the mark a part of the word.
 */
const quoted = (word: string) =>`"${word.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, '$&$&')}"`;

/** JSON in ASCII alone: by whatever code page PowerShell reads its input, it reads this aright. */
const asciiJson = (value: unknown) =>JSON.stringify(value).replace(/[^\x20-\x7e]/g, character => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);

/**
 * Asks Windows to start the program.
 * @param command the program
 * @param args what it is started with
 * @param where its folder, and its environment
 * @returns its process; or why Windows did not
 *          start it (one of the two, and never both)
 */
function startByWindows(command: string, args: string[], { cwd, env }: {cwd: string, env: Record<string, string|undefined>}): {pid: number, why?: undefined}|{why: string, pid?: undefined} {
  const asked = {
    line: [command, ...args].map(quoted).join(' '),
    folder: cwd,
    env: Object.entries(env).filter(([, value]) => value !== undefined).map(([name, value]) => `${name}=${value}`),
  };
  const run = runScript(SCRIPT, { env, input: asciiJson(asked) });
  if (run.error) return { why: `PowerShell не запустился: ${run.error.message}` };
  let made;
  try {
    made = JSON.parse(run.stdout);
  } catch (err) {
    return { why: `PowerShell завершился с кодом ${run.status} и не сказал, что вышло` };
  }
  // (0: started, and the process is named; anything else is the code of a refusal, as Win32_Process.Create numbers them)
  return made.returned === 0 ? { pid: made.pid } : { why: `Windows отказала, код ${made.returned}` };
}

/**
 * @param command the program
 * @param args what it is started with
 * @param where its folder, and its environment
 * @returns `own`: it belongs to nobody, and goes on
 *          whatever becomes of whoever started it; false: it is a child, and on Windows ends with the job of
 *          this program, and `why` says why Windows did not start it of its own
 */
function startInBackground(command: string, args: string[], { cwd, env = process.env }: {cwd: string, env?: Record<string, string|undefined>}): {pid: number|undefined, own: boolean, why: string|null} {
  let why = null;
  if (process.platform === 'win32') {
    const made = startByWindows(command, args, { cwd, env });
    if (!made.why) return { pid: made.pid, own: true, why: null };
    ({ why } = made);
  }
  const child = spawn(command, args, { cwd, env, detached: true, windowsHide: true, stdio: 'ignore' });
  // (a program that cannot be started at all is told of by whoever waits for it to answer)
  child.on('error', () => {});
  child.unref();
  return { pid: child.pid, own: process.platform !== 'win32', why };
}

export { startInBackground };
