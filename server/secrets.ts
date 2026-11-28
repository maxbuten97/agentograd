/**
 * The file of secrets of the project (.env beside the programs): lines of NAME=value, read by Node
 * when a program is started with --env-file. A person writes it by hand; the «Подключение» window
 * of the town writes into it what the person types there (server/setup.ts).
 *
 * It is read the way Node reads it (the same parser), and what is in the environment already comes
 * before what the file says: as it does for a program started with the file.
 */

import fs from 'fs';
import util from 'util';

/** A line that sets a variable (commented out or not written at all, it sets nothing). */
const setting = (name: string) => new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=`);

/** @returns what the file says; nothing when there is no file */
function readSecrets(file: string): Record<string, string|undefined> {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw err;
  }
  return util.parseEnv(text);
}

/**
 * Sets a variable of the file, or takes it out of it (`value` null). The other lines stay as they
 * are, and the file is replaced whole: it is never half written.
 * @param name a name in capital Latin letters, digits and underscores
 * @param value written as it is: it must hold nothing a line of the file would read otherwise
 */
function writeSecret(file: string, name: string, value: string|null) {
  if (!/^[A-Z_][A-Z0-9_]*$/.test(name)) throw new TypeError(`no name of a variable: ${name}`);
  if (value !== null && !/^[\w:.\/-]+$/.test(value)) throw new TypeError('a value that a line of the file would read otherwise');
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  const ending = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/).filter(line => !setting(name).test(line));
  // (the file ends with the end of a line: what is added stands on a line of its own)
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  if (value !== null) lines.push(`${name}=${value}`);
  const draft = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(draft, lines.length ? `${lines.join(ending)}${ending}` : '', { mode: 0o600 });
  try {
    fs.renameSync(draft, file);
  } catch (err) {
    fs.rmSync(draft, { force: true });
    throw err;
  }
}

export { readSecrets, writeSecret };
