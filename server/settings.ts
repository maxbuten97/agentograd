/**
 * What this computer remembers between runs: one JSON file in the home directory, shared by the
 * local server and the collector. Each of them writes its own fields and leaves the others alone.
 *
 *   code, server, detail, machine   the collector's (server/collector.ts)
 *   city, place                     where the town stands, for its weather (server/weather.ts)
 *
 * The two programs may write at the same moment (both find the place of the weather at start).
 * So a change is made under a lock (read, change, write: nobody else's field is lost), and the file
 * is replaced whole (written beside it, then renamed over it): it is never half written.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { BUSY, pause, whileBusy, replaceFile } from './files.ts';

const SETTINGS_FILE = path.join(os.homedir(), '.agentograd.json');
const LOCK_FILE = `${SETTINGS_FILE}.lock`;
/** How long a program waits for the other one to finish its change. */
const LOCK_WAIT_MS = 3000;
/** A lock this old was left by a program that ended before it could take it away. */
const LOCK_STALE_MS = 10000;

/** The settings file holds something that cannot be read as settings, or cannot be changed now. */
class SettingsError extends Error {}

/** @returns what is saved; nothing when there is no file yet */
function readSettings(): Record<string, unknown> {
  let raw;
  try {
    raw = whileBusy(() => fs.readFileSync(SETTINGS_FILE, 'utf8'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {}; // first run
    throw err;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new SettingsError(`Файл настроек ${SETTINGS_FILE} повреждён. Удалите его (сборщик делает это по --forget) и задайте настройки заново.`);
  }
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
}

/** Runs `work` while this program alone may change the settings file. */
function underLock<Done>(work: () => Done): Done {
  const until = Date.now() + LOCK_WAIT_MS;
  let lock;
  for (;;) {
    try {
      lock = fs.openSync(LOCK_FILE, 'wx');
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST' && !BUSY.has((err as NodeJS.ErrnoException).code)) throw err;
      const stat = fs.statSync(LOCK_FILE, { throwIfNoEntry: false });
      if (stat && Date.now() - stat.mtimeMs > LOCK_STALE_MS) {
        fs.rmSync(LOCK_FILE, { force: true });
        continue;
      }
      if (Date.now() > until) throw new SettingsError(`Файл настроек ${SETTINGS_FILE} занят другой программой Агентограда. Если её нет, удалите ${LOCK_FILE}.`);
      pause(20);
    }
  }
  try {
    return work();
  } finally {
    fs.closeSync(lock);
    fs.rmSync(LOCK_FILE, { force: true });
  }
}

/**
 * Writes `changes` over what is saved; a field given as null is removed.
 * @returns the settings as they are now
 */
function saveSettings(changes: Record<string, unknown>): Record<string, unknown> {
  return underLock(() => {
    const settings = { ...readSettings(), ...changes };
    for (const [name, value] of Object.entries(settings)) {
      if (value === null || value === undefined) delete settings[name];
    }
    replaceFile(SETTINGS_FILE, JSON.stringify(settings, null, 2));
    return settings;
  });
}

function forgetSettings() {
  underLock(() => whileBusy(() => fs.rmSync(SETTINGS_FILE, { force: true })));
}

export { SETTINGS_FILE, SettingsError, readSettings, saveSettings, forgetSettings };
