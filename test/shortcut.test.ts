// The town as a program of the computer:
//   keeper/shortcut.ts    a shortcut in one of the person's own folders: made, read, removed
//   keeper/autostart.ts   the one that starts the keeper when they log on
//   keeper/desktop.ts     the ones they open the town by, with its emblem
//   keeper/window.ts      the town in a window of its own
//
// Every test here runs in a profile of Windows that the tests make for themselves (testkit/profile.ts):
// the folders of whoever runs them are out of reach, and the suite fails if one of their shortcuts
// has changed all the same. No browser is ever started: for these tests this program is on a
// computer that has none, and where one is needed, a program of Windows that does nothing with what
// it is told stands in for it.

import { describe, test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as shortcut from '../keeper/shortcut.ts';
import * as autostart from '../keeper/autostart.ts';
import * as desktop from '../keeper/desktop.ts';
import { BROWSERS, findBrowser, windowArgs, show } from '../keeper/window.ts';
import * as icon from '../server/icon.ts';
import { removeFolder } from '../testkit/programs.ts';
import { windows, LINK_NAME, noFolder, ownProfile, watchOwnShortcuts, computer, noBrowsers } from '../testkit/profile.ts';

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'agentograd-shortcut-'));
let folders = 0;

/** A folder of the test's own. */
function folder(name = 'folder') {
  const dir = path.join(sandbox, `${name}-${++folders}`);
  fs.mkdirSync(dir);
  return dir;
}

after(() => removeFolder(sandbox));
watchOwnShortcuts();
const profile = ownProfile(folder);
noBrowsers(folder);

const skip = !windows && 'a shortcut is a thing of Windows';
const keeper = { node: 'C:\\Program Files\\nodejs\\node.exe', script: 'C:\\Мои проекты\\Агентоград\\keeper.ts', cwd: 'C:\\Мои проекты\\Агентоград' };
const says = { target: keeper.node, args: `"${keeper.script}" start`, cwd: keeper.cwd, note: 'заметка' };
const PLACES = Object.keys(shortcut.PLACES) as Array<keyof typeof shortcut.PLACES>;

/** The emblem as a file of the test's own. */
function emblemFile() {
  const file = path.join(folder('emblem'), 'agentograd.ico');
  fs.writeFileSync(file, icon.ico());
  return file;
}

// ---------------------------------------------------------------------------------------------
// A shortcut
// ---------------------------------------------------------------------------------------------

describe('keeper/shortcut.ts: a shortcut in one of the person\'s own folders', () => {
  test('the places: the Startup folder, the desktop, the programs of the Start menu', () => {
    assert.deepEqual(PLACES, ['Startup', 'DesktopDirectory', 'Programs']);
    assert.equal(shortcut.MINIMIZED, 7, 'the window of the moment it takes to start the keeper is opened minimized');
  });

  test('made, read, written anew and removed, in each place of a profile whose name has spaces and Russian letters', { skip }, () => {
    for (const place of PLACES) {
      const link = path.join(profile.folders![place], LINK_NAME);
      assert.equal(shortcut.read(place, LINK_NAME), null, place);
      assert.equal(shortcut.remove(place, LINK_NAME), null, `${place}: nothing to remove`);

      assert.deepEqual(shortcut.write(place, LINK_NAME, says), { link });
      assert.equal(fs.existsSync(link), true, link);
      assert.deepEqual(shortcut.read(place, LINK_NAME), { link, target: keeper.node, args: says.args, cwd: keeper.cwd, window: 7, icon: ',0' }, `${place}: no icon of its own`);

      // written anew, with other things to say and an icon: the same shortcut
      const emblem = emblemFile();
      shortcut.write(place, LINK_NAME, { ...says, args: `"${keeper.script}" open`, icon: `${emblem},0` });
      assert.deepEqual(shortcut.read(place, LINK_NAME), { link, target: keeper.node, args: `"${keeper.script}" open`, cwd: keeper.cwd, window: 7, icon: `${emblem},0` });

      // other files of the folder are nobody's business
      const other = path.join(profile.folders![place], 'Другое.lnk');
      fs.writeFileSync(other, 'x');
      assert.deepEqual(shortcut.remove(place, LINK_NAME), { link });
      assert.deepEqual([fs.existsSync(link), fs.existsSync(other)], [false, true]);
      assert.equal(shortcut.read(place, LINK_NAME), null);
      assert.equal(shortcut.remove(place, LINK_NAME), null);
    }
    // each place is a folder of its own: what was done in one left the others alone
    for (const place of PLACES) assert.equal(fs.existsSync(path.join(profile.folders![place], 'Другое.lnk')), true, place);
  });

  test('a profile without the folder of a place: nothing is made, read or removed there, and that is said', { skip }, () => {
    // (from the innermost: the Startup folder is inside that of the programs)
    for (const place of PLACES) {
      fs.rmSync(profile.folders![place], { recursive: true });
      for (const act of [() => shortcut.read(place, LINK_NAME), () => shortcut.remove(place, LINK_NAME), () => shortcut.write(place, LINK_NAME, says)]) assert.throws(act, noFolder(place));
      assert.equal(fs.existsSync(profile.folders![place]), false, `${place}: no folder was made for it`);
    }
    assert.match(shortcut.PLACES.Startup, /автозагрузки/);
    assert.match(shortcut.PLACES.DesktopDirectory, /рабочего стола/);
    assert.match(shortcut.PLACES.Programs, /«Пуск»/);
  });

  test('when Windows does not let it be made, that is said in words', { skip }, () => {
    // (something else stands where the shortcut would be: a folder of its name)
    fs.mkdirSync(path.join(profile.folders!.DesktopDirectory, LINK_NAME));
    assert.throws(() => shortcut.write('DesktopDirectory', LINK_NAME, says), error => {
      assert.ok(error instanceof shortcut.Failed, String(error));
      assert.ok(error.message.includes(LINK_NAME) && !error.message.includes('CLIXML') && !error.message.includes('AGENTOGRAD-TROUBLE'), error.message);
      return true;
    });
  });

  test('what is handed to the shortcut is data: no path is taken for a part of the script', { skip }, () => {
    const marker = path.join(folder('marker'), 'ran.txt');
    const hostile = `x"; Set-Content -LiteralPath '${marker}' -Value ran; $(Set-Content -LiteralPath '${marker}' -Value ran) '`;
    // (The note of a shortcut holds 260 characters, and one that is longer spoils the rest of it; a
    // path of this test may be of any length. So the note tries the same without naming one: by
    // the script's own name for the shortcut it has just made.)
    const hostileNote = 'x"; Remove-Item -LiteralPath $link; $(Remove-Item -LiteralPath $link) \'';
    shortcut.write('Startup', LINK_NAME, { target: keeper.node, args: hostile, cwd: keeper.cwd, note: hostileNote });
    assert.deepEqual(fs.readdirSync(profile.folders!.Startup), [LINK_NAME], 'the shortcut is there');
    assert.equal(shortcut.read('Startup', LINK_NAME)!.args, hostile, 'kept as it is, as text');
    assert.equal(fs.existsSync(marker), false, 'and nothing of it was run');
  });

  test('a place that is none of them is refused before anything is asked of Windows', { skip }, () => {
    // (Only reading is tried: Windows has folders by other names too, outside any profile, and a test
    // must not be the one to find out what a mistake here would write into them. Making and removing
    // go through the same door.)
    for (const place of ['Fonts', 'System', 'startup', '', 'constructor', '__proto__']) assert.throws(() => shortcut.read(place as never, LINK_NAME), TypeError, place);
  });

  test('elsewhere than on Windows: said to be arranged for Windows only', { skip: windows && 'this is Windows' }, () => {
    for (const act of [() => shortcut.read('Startup', LINK_NAME), () => autostart.enable(autostart.shortcutFor({ ...keeper, names: [] })), () => desktop.disable()]) assert.throws(act, shortcut.Unsupported);
  });
});

// ---------------------------------------------------------------------------------------------
// Starting with Windows
// ---------------------------------------------------------------------------------------------

describe('keeper/autostart.ts: the shortcut that starts the keeper when the person logs on', () => {
  test('what it says: the node that runs the keeper, the keeper in quotes, "start", and the programs that were named', () => {
    assert.deepEqual(autostart.shortcutFor({ ...keeper, names: [] }), {
      target: 'C:\\Program Files\\nodejs\\node.exe',
      args: '"C:\\Мои проекты\\Агентоград\\keeper.ts" start',
      cwd: 'C:\\Мои проекты\\Агентоград',
      note: 'Агентоград: запуск в фоне при входе в Windows',
    });
    // (the note says what the shortcut is for, and not which programs: those are named in what it starts)
    const some = autostart.shortcutFor({ ...keeper, names: ['server', 'collector'] });
    assert.deepEqual([some.args, some.note], ['"C:\\Мои проекты\\Агентоград\\keeper.ts" start server collector', 'Агентоград: запуск в фоне при входе в Windows']);
    assert.equal(autostart.LINK_NAME, 'Агентоград.lnk');
  });

  test('switched on, read, switched on again with other programs, and off: one shortcut, in the Startup folder and nowhere else', { skip }, () => {
    const link = path.join(profile.folders!.Startup, 'Агентоград.lnk');
    assert.equal(autostart.read(), null);
    assert.equal(autostart.disable(), null, 'nothing to switch off');

    assert.deepEqual(autostart.enable(autostart.shortcutFor({ ...keeper, names: [] })), { link });
    assert.deepEqual(autostart.read(), { link, target: keeper.node, args: '"C:\\Мои проекты\\Агентоград\\keeper.ts" start', cwd: keeper.cwd, window: 7, icon: ',0' });
    autostart.enable(autostart.shortcutFor({ ...keeper, names: ['server'] }));
    assert.equal(autostart.read()!.args, '"C:\\Мои проекты\\Агентоград\\keeper.ts" start server');
    assert.deepEqual(fs.readdirSync(profile.folders!.Startup), ['Агентоград.lnk']);
    assert.deepEqual([fs.readdirSync(profile.folders!.DesktopDirectory), fs.readdirSync(profile.folders!.Programs)], [[], ['Startup']], 'the desktop and the Start menu were left alone');

    assert.deepEqual(autostart.disable(), { link });
    assert.deepEqual(fs.readdirSync(profile.folders!.Startup), []);
    assert.equal(autostart.read(), null);
  });
});

// ---------------------------------------------------------------------------------------------
// On the desktop and in the Start menu
// ---------------------------------------------------------------------------------------------

describe('keeper/desktop.ts: the shortcuts a person opens the town by', () => {
  test('what they say: the node that runs the keeper, the keeper in quotes, "open", and the first picture of the emblem', () => {
    assert.deepEqual(desktop.shortcutFor({ ...keeper, icon: 'C:\\Мои проекты\\Агентоград\\data\\keeper\\agentograd.ico' }), {
      target: 'C:\\Program Files\\nodejs\\node.exe',
      args: '"C:\\Мои проекты\\Агентоград\\keeper.ts" open',
      cwd: 'C:\\Мои проекты\\Агентоград',
      note: 'Агентоград: городок, в котором видно, чем заняты агенты',
      icon: 'C:\\Мои проекты\\Агентоград\\data\\keeper\\agentograd.ico,0',
    });
    assert.equal(desktop.LINK_NAME, 'Агентоград.lnk');
  });

  test('switched on: «Агентоград» on the desktop and in the Start menu, with the emblem; off: both are gone', { skip }, () => {
    const emblem = emblemFile();
    const onDesktop = path.join(profile.folders!.DesktopDirectory, 'Агентоград.lnk');
    const inMenu = path.join(profile.folders!.Programs, 'Агентоград.lnk');
    assert.deepEqual(desktop.read(), []);
    assert.deepEqual(desktop.disable(), [], 'nothing to switch off');

    const what = desktop.shortcutFor({ ...keeper, icon: emblem });
    assert.deepEqual(desktop.enable(what), [{ place: 'на рабочем столе', link: onDesktop }, { place: 'в меню «Пуск»', link: inMenu }]);
    const each = { target: keeper.node, args: '"C:\\Мои проекты\\Агентоград\\keeper.ts" open', cwd: keeper.cwd, window: 7, icon: `${emblem},0` };
    assert.deepEqual(desktop.read(), [{ place: 'на рабочем столе', link: onDesktop, ...each }, { place: 'в меню «Пуск»', link: inMenu, ...each }]);
    assert.deepEqual(fs.readdirSync(profile.folders!.Startup), [], 'the Startup folder was left alone');

    // only one of them is left (the person threw the other away): that one is told of, and removed
    fs.rmSync(onDesktop);
    assert.deepEqual(desktop.read().map(found => found.place), ['в меню «Пуск»']);
    assert.deepEqual(desktop.disable(), [{ place: 'в меню «Пуск»', link: inMenu }]);
    assert.deepEqual([fs.readdirSync(profile.folders!.DesktopDirectory), fs.readdirSync(profile.folders!.Programs)], [[], ['Startup']]);
    assert.deepEqual(desktop.disable(), []);
  });
});

// ---------------------------------------------------------------------------------------------
// A window of its own
// ---------------------------------------------------------------------------------------------

describe('keeper/window.ts: the town in a window of its own', () => {
  test('what a browser is started with: the address as an application, and nothing else', () => {
    assert.deepEqual(windowArgs('http://localhost:4747'), ['--app=http://localhost:4747']);
    assert.deepEqual(BROWSERS.map(browser => browser.name), ['Chrome', 'Яндекс Браузер', 'Brave', 'Edge'], 'one the person installed themselves, before the one Windows came with');
  });

  test('the first of the browsers that is there is taken: under the folders the environment names, and nowhere else', { skip }, () => {
    const { dirs, put } = computer(folder);
    assert.equal(findBrowser(dirs), null, 'none is there');
    assert.equal(findBrowser({}), null, 'no folder is named');
    assert.equal(findBrowser(), null, 'left to itself it looks where this program\'s own environment says: on the computer of the tests, which has none');

    const edge86 = put('Edge', { under: 'ProgramFiles(x86)', content: '' });
    assert.deepEqual(findBrowser(dirs), { name: 'Edge', exe: edge86 });
    const edge = put('Edge', { under: 'ProgramFiles', content: '' });
    assert.deepEqual(findBrowser({ ...dirs, 'ProgramFiles(x86)': undefined }), { name: 'Edge', exe: edge }, 'wherever of its places it is');
    const brave = put('Brave', { under: 'LOCALAPPDATA', content: '' });
    assert.deepEqual(findBrowser(dirs), { name: 'Brave', exe: brave }, 'a browser the person installed, before the one of Windows');
    const yandex = put('Яндекс Браузер', { content: '' });
    assert.deepEqual(findBrowser(dirs), { name: 'Яндекс Браузер', exe: yandex });
    const chrome = put('Chrome', { under: 'LOCALAPPDATA', content: '' });
    assert.deepEqual(findBrowser(dirs), { name: 'Chrome', exe: chrome });
    assert.deepEqual(findBrowser({ ...dirs, LOCALAPPDATA: undefined }), { name: 'Edge', exe: edge86 }, 'a folder that is not named is not looked into');
  });

  test('shown: by the browser that was found; none: nobody is started, and that is told; one that cannot be started: said, with its name', { skip }, async () => {
    const none = computer(folder);
    assert.equal(await show('http://localhost:1', none.dirs), null);
    assert.equal(await show('http://localhost:1'), null, 'nor on the computer of the tests');

    const works = computer(folder);
    const exe = works.put('Edge');
    assert.deepEqual(await show('http://localhost:1', works.dirs), { name: 'Edge', exe });

    const broken = computer(folder);
    broken.put('Chrome', { content: 'this is no program\n' });
    await assert.rejects(show('http://localhost:1', broken.dirs), (error: Error) => /^Chrome: /.test(error.message));
  });

  test('elsewhere than on Windows no browser is looked for', { skip: windows && 'this is Windows' }, async () => {
    assert.equal(findBrowser(process.env), null);
    assert.equal(await show('http://localhost:1'), null);
  });
});
