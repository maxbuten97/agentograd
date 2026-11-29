/**
 * A profile of Windows for tests of what writes into a person's own folders (the Startup folder,
 * the desktop, the Start menu).
 *
 * Windows looks for those folders under the profile that the environment names, so a test that runs
 * in a profile of its own cannot reach the real ones — not by what it does, and not by a mistake in
 * what it tests. A parameter that names "another folder for the tests" would be no such protection:
 * it holds only as long as the code under test honours it.
 *
 * (Kept outside test/: the test runner takes every file of that folder for a test.)
 */

import { before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import * as shortcut from '../keeper/shortcut.ts';
import { BROWSERS, findBrowser } from '../keeper/window.ts';
import { ROOT, snapshot } from './programs.ts';

const windows = process.platform === 'win32';

/**
 * The names by which the environment says where the programs of a computer are kept
 * (keeper/window.ts looks for browsers there). The last is not looked into, but it has to say the
 * same as ProgramFiles: Windows itself tells a program of 64 bits its ProgramFiles from it, whatever
 * the program was started with.
 */
const PROGRAM_FOLDERS = ['ProgramFiles(x86)', 'ProgramFiles', 'LOCALAPPDATA', 'ProgramW6432'];

/** Folders for those names, all of them the tests' own and empty. */
function programFolders(folder: (name: string) => string) {
  const dirs = { 'ProgramFiles(x86)': folder('programs'), ProgramFiles: folder('programs'), LOCALAPPDATA: folder('programs') };
  return { ...dirs, ProgramW6432: dirs.ProgramFiles };
}

/** The name of the shortcuts of the project, in every folder they are put in. */
const LINK_NAME = 'Агентоград.lnk';

/** A place a shortcut can be put in, as Windows names it. */
type Place = keyof typeof shortcut.PLACES;

/** Where Windows keeps the folders of a profile that a shortcut can be put in (keeper/shortcut.ts PLACES). */
function foldersOf(profile: string) {
  const programs = path.join(profile, 'AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  return { Startup: path.join(programs, 'Startup'), DesktopDirectory: path.join(profile, 'Desktop'), Programs: programs };
}

/** What is said of a profile that has no folder for a place. */
const noFolder = (place: Place) => (error: unknown) => error instanceof shortcut.Failed && error.message === `у этого пользователя Windows нет ${shortcut.PLACES[place]}`;

/**
 * Does something as a program of another profile of Windows would: what this program starts
 * meanwhile (the PowerShell that makes a shortcut) looks for the person's folders under `profile`.
 */
function inProfile<Done>(profile: string, act: () => Done): Done {
  const own = process.env.USERPROFILE;
  process.env.USERPROFILE = profile;
  try {
    return act();
  } finally {
    if (own === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = own;
  }
}

/**
 * Fails unless the profile this program is in right now has none of the folders a shortcut can be
 * put in. Only reads. A profile a test has just made has none, and a real one has them all: so this
 * is how a test knows, before it writes anything, that it is not looking at somebody's real folders.
 */
function assertNobodysProfile() {
  // (the names of an object are told as texts: these are the places, each by its name)
  for (const place of Object.keys(shortcut.PLACES) as Place[]) assert.throws(() => shortcut.read(place, LINK_NAME), noFolder(place), `the profile of the tests has a folder for ${place}: it is not a profile of the tests`);
}

/**
 * Gives the tests of the suite it is called in a profile of their own, with its folders made anew
 * (and empty) before every test. Elsewhere than on Windows it does nothing.
 * @param folder makes a folder of the tests' own
 * @returns filled in when the suite begins
 */
function ownProfile(folder: (name: string) => string): {dir: string|null, folders: ReturnType<typeof foldersOf>|null} {
  const profile = { dir: null as string | null, folders: null as { Startup: string; DesktopDirectory: string; Programs: string; } | null };
  let own: string | undefined;

  before(() => {
    if (!windows) return;
    // (a name with a space and Russian letters, as many a real profile has)
    profile.dir = folder('профиль пользователя');
    own = process.env.USERPROFILE;
    process.env.USERPROFILE = profile.dir;
    // were this to fail, no test of the suite would run, and nothing would have been written anywhere
    assertNobodysProfile();
    profile.folders = foldersOf(profile.dir);
  });

  beforeEach(() => {
    if (!windows) return;
    // (the Startup folder is inside that of the programs)
    for (const dir of [profile.folders!.Programs, profile.folders!.DesktopDirectory]) fs.rmSync(dir, { recursive: true, force: true });
    for (const dir of Object.values(profile.folders!)) fs.mkdirSync(dir, { recursive: true });
  });

  after(() => {
    if (!windows) return;
    if (own === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = own;
  });

  return profile;
}

/**
 * A tripwire for the suite it is called in: the shortcuts of whoever runs the tests, in their own
 * folders, are as they were when the suite is over — or the suite fails, and says so.
 */
function watchOwnShortcuts() {
  let files: string[];
  let was: Array<ReturnType<typeof snapshot>>;

  before(() => {
    files = Object.values(foldersOf(os.homedir())).map(dir => path.join(dir, LINK_NAME));
    was = files.map(snapshot);
  });

  after(() => {
    files.forEach((file, i) => assert.deepEqual(snapshot(file), was[i], `${file} was touched: the tests got out of their own profile`));
  });
}

/**
 * A computer of a test, as far as its browsers go: the folders programs are kept in, all of them
 * folders of the test and empty, and a way to put a file where a browser would be.
 * @param folder makes a folder of the tests' own
 * @returns
 *          `dirs`: what the environment of that computer says; `put`: puts the browser called `name` there —
 *          a program of Windows that does nothing with what it is told, or a file with `content` — and says where
 */
function computer(folder: (name: string) => string): {dirs: Record<string, string>, put: (name: string, how?: {under?: string, content?: string}) => string} {
  const dirs: Record<string, string> = programFolders(folder);
  const put = (name: string, { under, content }: {under?: string, content?: string} = {}) => {
    const browser = BROWSERS.find(known => known.name === name);
    assert.ok(browser && (!under || browser.under.includes(under)), `${name} is not looked for there`);
    const exe = path.join(dirs[under || browser.under[0]], ...browser.file);
    fs.mkdirSync(path.dirname(exe), { recursive: true });
    if (content === undefined) fs.copyFileSync(path.join(process.env.SystemRoot!, 'System32', 'whoami.exe'), exe);
    else fs.writeFileSync(exe, content);
    return exe;
  };
  return { dirs, put };
}

/**
 * For the tests of the suite it is called in, this very program is on a computer without browsers:
 * the folders its environment names for programs are empty folders of the tests. Nothing in the
 * suite can then start a real browser — not a test, and not a mistake in what is tested that makes
 * it look where this program's own environment says. Before any test runs it is made sure, by
 * looking only, that no browser is found. Elsewhere than on Windows it does nothing.
 * @param folder makes a folder of the tests' own
 */
function noBrowsers(folder: (name: string) => string) {
  const own = new Map();

  before(() => {
    if (!windows) return;
    for (const [name, dir] of Object.entries(programFolders(folder))) {
      own.set(name, process.env[name]);
      process.env[name] = dir;
    }
    assert.equal(findBrowser(), null, 'a browser is found on the computer of the tests');
  });

  after(() => {
    for (const [name, value] of own) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
}

/** Runs a few lines of this project's code as a program of its own, in an environment, and hands back what they print (as JSON). */
function lookFrom(env: { USERPROFILE: string; HOME: string; CLAUDE_CONFIG_DIR: string; }, lines: string) {
  const run = spawnSync(process.execPath, ['-e', lines], { env, cwd: ROOT, encoding: 'utf8', windowsHide: true, timeout: 60000 });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

/**
 * The browser a program started in an environment would find; null when it would find none.
 * (It only looks.) A test that is about to have a program open a window asks this first: what is
 * found has to be what the test has put there, and not a browser of whoever runs the tests.
 */
function browserSeenFrom(env: { USERPROFILE: string; HOME: string; CLAUDE_CONFIG_DIR: string; }) {
  return lookFrom(env, `process.stdout.write(JSON.stringify(require(${JSON.stringify(path.join(ROOT, 'keeper', 'window.ts'))}).findBrowser()))`);
}

/**
 * Fails unless a program started in an environment would find itself in a profile that has none
 * of the folders a shortcut can be put in (see assertNobodysProfile; it only looks). A test that is
 * about to have a program make shortcuts asks this first, and makes the folders afterwards.
 */
function assertNobodysProfileFrom(env: { USERPROFILE: string; HOME: string; CLAUDE_CONFIG_DIR: string; }) {
  const seen = lookFrom(env, [
    `const shortcut = require(${JSON.stringify(path.join(ROOT, 'keeper', 'shortcut.ts'))});`,
    'const seen = {};',
    `for (const place of Object.keys(shortcut.PLACES)) { try { seen[place] = shortcut.read(place, ${JSON.stringify(LINK_NAME)}); } catch (err) { seen[place] = err instanceof shortcut.Failed ? err.message : String(err); } }`,
    'process.stdout.write(JSON.stringify(seen));',
  ].join('\n'));
  assert.deepEqual(seen, Object.fromEntries(Object.entries(shortcut.PLACES).map(([place, words]) => [place, `у этого пользователя Windows нет ${words}`])), 'the profile a program of the test would work in is not a profile of the tests');
}

export {
  windows, LINK_NAME, PROGRAM_FOLDERS, foldersOf, noFolder, inProfile, assertNobodysProfile, assertNobodysProfileFrom, ownProfile, watchOwnShortcuts,
  computer, noBrowsers, browserSeenFrom,
};
