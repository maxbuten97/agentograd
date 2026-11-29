/**
 * The town in a window of its own: no address bar, no tabs, its emblem on the taskbar. That is how a
 * browser of the Chromium family shows the page it is started with as `--app=<address>`; Windows
 * comes with one (Edge), and many people have another.
 *
 * Nothing else is ever started from here: where none of these browsers is found, whoever asked is
 * told so, and shows the address to the person instead.
 */

import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';

/**
 * The browsers that can do it, and where each is kept: under the folders of Windows that the
 * environment names. They are looked for in this order: one the person has installed themselves is
 * the one they use, and is taken before the one Windows came with.
 */
const BROWSERS = [
  { name: 'Chrome', under: ['ProgramFiles', 'ProgramFiles(x86)', 'LOCALAPPDATA'], file: ['Google', 'Chrome', 'Application', 'chrome.exe'] },
  { name: 'Яндекс Браузер', under: ['LOCALAPPDATA'], file: ['Yandex', 'YandexBrowser', 'Application', 'browser.exe'] },
  { name: 'Brave', under: ['ProgramFiles', 'LOCALAPPDATA'], file: ['BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'] },
  { name: 'Edge', under: ['ProgramFiles(x86)', 'ProgramFiles'], file: ['Microsoft', 'Edge', 'Application', 'msedge.exe'] },
];

/**
 * @param env the environment that names the folders of Windows
 * @returns the first of the browsers that is there; null when none is (or this is not Windows)
 */
function findBrowser(env: Record<string, string|undefined> = process.env): {name: string, exe: string}|null {
  if (process.platform !== 'win32') return null;
  for (const { name, under, file } of BROWSERS) {
    for (const variable of under) {
      const exe = env[variable] ? path.join(env[variable], ...file) : null;
      if (exe && fs.existsSync(exe)) return { name, exe };
    }
  }
  return null;
}

/** What a browser is started with to show a page as an application of its own. */
const windowArgs = (url: string) => [`--app=${url}`];

/**
 * Shows a page in a window of its own.
 * @returns the browser that shows it; null when there is none to do it.
 *          Rejects when the browser that was found could not be started.
 */
function show(url: string, env: Record<string, string|undefined> = process.env): Promise<{name: string, exe: string}|null> {
  return new Promise((resolve, reject) => {
    const browser = findBrowser(env);
    if (!browser) {
      resolve(null);
      return;
    }
    const notStarted = (err: Error) => reject(new Error(`${browser.name}: ${err.message}`));
    let child;
    try {
      // Of its own: the window stays when this program has ended. And started in the browser's own
      // folder: a program keeps hold of the folder it was started in, and the project's is not its to hold.
      child = spawn(browser.exe, windowArgs(url), { cwd: path.dirname(browser.exe), detached: true, stdio: 'ignore' });
    } catch (err) {
      // (what `spawn` throws when it cannot even try is an Error)
      notStarted(err as Error);
      return;
    }
    child.once('error', notStarted);
    child.once('spawn', () => {
      child.unref();
      resolve(browser);
    });
  });
}

export { BROWSERS, findBrowser, windowArgs, show };
