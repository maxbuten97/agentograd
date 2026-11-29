/**
 * PowerShell, for what only Windows itself can do: a shortcut is a COM object of Windows, and a
 * program that is to belong to nobody is started by WMI. Node has no way to either.
 *
 * A script is handed over whole, whatever characters it holds. What it works on is never a part of
 * its text: that comes in environment variables or on the standard input, so no path and no name
 * can be taken for a piece of the script.
 */

import { spawnSync } from 'child_process';

/** A script as PowerShell takes it whole: its UTF-16 text in base64. */
const encoded = (lines: string[]) =>Buffer.from(lines.join('\n'), 'utf16le').toString('base64');

/**
 * Runs a script and waits for it.
 * @param lines the script
 * @param how the environment it runs in, and what it
 *        finds on its standard input (in ASCII: by which code page PowerShell reads its input is not ours to say)
 * @returns `error` when PowerShell could not be started at
 *          all; otherwise the code it ended with (`status`) and what it wrote (`stdout`, `stderr`)
 */
function runScript(lines: string[], { env, input }: {env: Record<string, string|undefined>, input?: string}): import('child_process').SpawnSyncReturns<string> {
  return spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded(lines)], { env, input, encoding: 'utf8', windowsHide: true, timeout: 60000 });
}

export { runScript };
