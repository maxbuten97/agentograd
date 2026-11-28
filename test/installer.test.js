// The program on its way to another computer:
//   keeper/pak.js         which files it is made of, and the one file that holds them
//   keeper/installer.js   the .exe that carries it (made by IExpress, which Windows comes with)
//   keeper/setup/         what that .exe runs where it is opened
//
// The installing itself is done for real, on a computer of the test's own: a profile of Windows, a
// folder for programs, a port — and no browsers (testkit/profile.js). Before anything is run there it
// is made sure, by looking only, that this is what a program started by the test would see.

import { describe, test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';

import * as pak from '../keeper/pak.js';
import * as installer from '../keeper/installer.js';
import { ask } from '../keeper/control.js';
import { ROOT, freePort, environment, removeFolder } from '../testkit/programs.js';
import { windows, LINK_NAME, foldersOf, inProfile, watchOwnShortcuts, computer, browserSeenFrom, assertNobodysProfileFrom } from '../testkit/profile.js';
import * as desktop from '../keeper/desktop.js';
import * as autostart from '../keeper/autostart.js';

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'agentograd-installer-'));
let folders = 0;

/** A folder of the test's own. */
function folder(name = 'folder') {
  const dir = path.join(sandbox, `${name}-${++folders}`);
  fs.mkdirSync(dir);
  return dir;
}

/** What a keeper has started is ended when the tests are over, whatever became of them. */
const started = new Set();
after(async () => {
  for (const pid of started) {
    try {
      process.kill(pid);
    } catch (err) {
      // (gone already)
    }
  }
  await removeFolder(sandbox);
});
watchOwnShortcuts();

/** Every file under a folder, by its name from that folder with forward slashes. */
function filesUnder(dir, prefix = '') {
  return fs.readdirSync(path.join(dir, prefix), { withFileTypes: true }).flatMap(entry => {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    return entry.isDirectory() ? filesUnder(dir, name) : [name];
  }).sort();
}

// ---------------------------------------------------------------------------------------------
// What the program is made of
// ---------------------------------------------------------------------------------------------

describe('keeper/pak.js: the program as it travels', () => {
  test('it is made of the parts that are named: the code and the page, and nothing a program has saved or been told in secret', () => {
    assert.deepEqual(pak.PARTS, ['keeper.js', 'server.js', 'relay.js', 'tunnel.js', 'collector.js', 'package.json', 'README.md', 'TELEGRAM.md', 'LICENSE.txt', 'keeper', 'server', 'relay', 'public']);
    const files = pak.filesOf(ROOT);
    // (the licence travels with every copy: it says so itself)
    assert.match(fs.readFileSync(path.join(ROOT, 'LICENSE.txt'), 'utf8'), /^MIT License\n\nCopyright \(c\) \d{4} \S.*\n\nPermission is hereby granted, free of charge/);
    for (const needed of ['keeper.js', 'server.js', 'collector.js', 'tunnel.js', 'relay.js', 'package.json', 'LICENSE.txt', 'keeper/supervisor.js', 'keeper/setup/setup.cmd', 'keeper/setup/setup.js', 'server/config.js', 'server/icon.js', 'relay/bot.js', 'public/index.html', 'public/js/main.js']) {
      assert.ok(files.includes(needed), needed);
    }
    assert.deepEqual(files.filter(name => /(^|\/)\.env|^data\/|^test|^dist\/|^\.claude|^node_modules|CLAUDE\.md|\.log$|\.lnk$|\.exe$/.test(name)), []);
    assert.deepEqual([...new Set(files.map(name => name.split('/')[0]))].sort(), [...pak.PARTS].sort(), 'each of the parts, and nothing else');
    assert.equal(new Set(files).size, files.length);
  });

  test('whatever else lies in the folder of the project stays behind: not a byte of a secret or of a journal is in the pak', () => {
    const root = folder('project');
    for (const part of pak.PARTS) {
      if (path.extname(part)) fs.writeFileSync(path.join(root, part), `the file ${part}\n`);
      else {
        fs.mkdirSync(path.join(root, part, 'inside'), { recursive: true });
        fs.writeFileSync(path.join(root, part, 'inside', 'code.js'), `code of ${part}\n`);
      }
    }
    fs.writeFileSync(path.join(root, '.env'), 'TELEGRAM_BOT_TOKEN=SECRET-TOKEN-OF-THE-TEST\n');
    fs.mkdirSync(path.join(root, 'data', 'keeper', 'logs'), { recursive: true });
    fs.writeFileSync(path.join(root, 'data', 'keeper', 'logs', 'tunnel.log'), 'WHAT-A-PROGRAM-HAS-SAVED\n');
    fs.mkdirSync(path.join(root, 'dist'));
    fs.writeFileSync(path.join(root, 'dist', 'Agentograd-Setup.exe'), 'AN-EARLIER-INSTALLER');
    fs.writeFileSync(path.join(root, 'notes.txt'), 'NOTES-OF-THE-PERSON');

    // (the files of a folder are taken in the order of their names, whatever order the disk hands them out in:
    // the same program makes the same pak on any computer)
    for (const name of ['b.js', 'a.js', 'c.js']) fs.writeFileSync(path.join(root, 'keeper', name), `keeper/${name}\n`);
    const files = pak.filesOf(root);
    assert.deepEqual(files.filter(name => name.startsWith('keeper/')), ['keeper/a.js', 'keeper/b.js', 'keeper/c.js', 'keeper/inside/code.js']);
    assert.equal(files.length, pak.PARTS.length + 3);
    const whole = zlib.gunzipSync(pak.pack(root)).toString('latin1');
    for (const left of ['SECRET-TOKEN-OF-THE-TEST', 'TELEGRAM_BOT_TOKEN', 'WHAT-A-PROGRAM-HAS-SAVED', 'AN-EARLIER-INSTALLER', 'NOTES-OF-THE-PERSON', '.env', 'tunnel.log']) {
      assert.equal(whole.includes(left), false, left);
    }
    assert.ok(whole.includes('code of keeper') && whole.includes('the file server.js'));

    // a part that is not there: said, rather than left out in silence
    fs.rmSync(path.join(root, 'relay'), { recursive: true });
    assert.throws(() => pak.filesOf(root), error => error.code === 'ENOENT');
  });

  test('packed and opened again it is the same files, byte for byte; unpacked over an older copy it replaces it', () => {
    const files = pak.filesOf(ROOT);
    const packed = pak.pack(ROOT);
    assert.ok(packed.equals(pak.pack(ROOT)), 'the same program makes the same pak');
    const opened = pak.open(packed);
    assert.deepEqual(opened.map(file => file.name), files);
    for (const { name, content } of opened) assert.ok(content.equals(fs.readFileSync(path.join(ROOT, name))), name);

    const target = path.join(folder('target'), 'made', 'on', 'the', 'way');
    fs.mkdirSync(path.join(target, 'server'), { recursive: true });
    fs.writeFileSync(path.join(target, 'server', 'config.js'), 'an older one');
    fs.writeFileSync(path.join(target, 'kept.txt'), 'not a file of the program');
    assert.deepEqual(pak.unpack(packed, target), files);
    assert.deepEqual(filesUnder(target), [...files, 'kept.txt'].sort());
    for (const name of files) assert.ok(fs.readFileSync(path.join(target, name)).equals(fs.readFileSync(path.join(ROOT, name))), name);
  });

  test('what is no pak of ours is refused whole: nothing of it is written anywhere', () => {
    /** A file made the way a pak is, of a list and of what it is said to hold. */
    const made = (list, contents = Buffer.alloc(0), magic = 'AGENTOGRAD-PAK-1\n') => {
      const json = Buffer.from(typeof list === 'string' ? list : JSON.stringify(list));
      const length = Buffer.alloc(4);
      length.writeUInt32BE(json.length, 0);
      return zlib.gzipSync(Buffer.concat([Buffer.from(magic, 'latin1'), length, json, contents]));
    };
    assert.deepEqual(pak.open(made([['a/b.txt', 3], ['c.txt', 0]], Buffer.from('abc'))).map(file => [file.name, String(file.content)]), [['a/b.txt', 'abc'], ['c.txt', '']], 'the way a pak is made');

    const target = path.join(folder('target'), 'here');
    const refused = {
      'not packed at all': Buffer.from('this is no pak'),
      'packed, but something else': zlib.gzipSync(Buffer.from('this is no pak')),
      'packed, and empty': zlib.gzipSync(Buffer.alloc(0)),
      'another kind of pak': made([['a.txt', 1]], Buffer.from('a'), 'AGENTOGRAD-PAK-2\n'),
      'a list that is no list': made('{"a.txt": 1}', Buffer.from('a')),
      'a list that cannot be read': made('[["a.txt", 1]', Buffer.from('a')),
      'less than its list says': made([['a.txt', 5]], Buffer.from('abc')),
      'more than its list says': made([['a.txt', 1]], Buffer.from('abc')),
      'a size that is none': made([['a.txt', -1]], Buffer.from('a')),
      'a size below nothing, made up for by the next': made([['a.txt', -1], ['b.txt', 2]], Buffer.from('x')),
      'a size in words': made([['a.txt', '1']], Buffer.from('a')),
    };
    for (const name of ['../evil.txt', 'a/../../evil.txt', '/evil.txt', 'C:/evil.txt', 'a\\evil.txt', 'a//b.txt', 'a/./b.txt', '..', '', 'имя.txt', 'a b.txt', 'a/', 'evil.txt\u0000']) {
      refused[`a name that leads elsewhere, or is none: ${JSON.stringify(name)}`] = made([[name, 1]], Buffer.from('x'));
    }
    for (const [what, file] of Object.entries(refused)) {
      assert.throws(() => pak.unpack(file, target), pak.NotAPak, what);
      assert.throws(() => pak.open(file), pak.NotAPak, what);
    }
    assert.equal(fs.existsSync(target), false, 'nothing was written');
    assert.deepEqual(filesUnder(sandbox).filter(name => name.endsWith('evil.txt')), []);
  });

  test('a file of the program whose name could not travel is said so when the pak is made', () => {
    const root = folder('project');
    for (const part of pak.PARTS) {
      if (path.extname(part)) fs.writeFileSync(path.join(root, part), '');
      else fs.mkdirSync(path.join(root, part));
    }
    assert.deepEqual(pak.filesOf(root), pak.PARTS.filter(part => path.extname(part)));
    fs.writeFileSync(path.join(root, 'public', 'новая картинка.png'), 'x');
    assert.throws(() => pak.filesOf(root), /новая картинка\.png/);
  });
});

// ---------------------------------------------------------------------------------------------
// The installer
// ---------------------------------------------------------------------------------------------

describe('the installer: one file that carries the program to another computer', { skip: !windows && 'made by a packer of Windows, for Windows' }, () => {
  /** the installer, made once for these tests; and its files, unpacked without running anything */
  let setup;
  let unpacked;

  test('made by the packer Windows comes with: it holds the program as a pak, how to open it, and what to run', () => {
    const made = installer.build({ root: ROOT });
    assert.equal(made.subarray(0, 2).toString('latin1'), 'MZ', 'a program of Windows');
    setup = path.join(folder('made'), 'Agentograd-Setup.exe');
    fs.writeFileSync(setup, made);

    // (unpacked only: asked like this, the installer runs nothing)
    unpacked = folder('unpacked');
    const run = spawnSync(setup, ['/Q', '/C', `/T:${unpacked}`], { timeout: 60000, windowsHide: true });
    assert.equal(run.status, 0);
    assert.deepEqual(fs.readdirSync(unpacked).sort(), ['app.pak', 'package.json', 'pak.js', 'setup.cmd', 'setup.js']);
    assert.ok(fs.readFileSync(path.join(unpacked, 'app.pak')).equals(pak.pack(ROOT)), 'the program, as keeper/pak.js packs it');
    assert.ok(fs.readFileSync(path.join(unpacked, 'pak.js')).equals(fs.readFileSync(path.join(ROOT, 'keeper', 'pak.js'))), 'pak.js');
    // the setup script is the project's own, but for the one line that names pak.js: here the two lie side by side
    const ours = fs.readFileSync(path.join(ROOT, 'keeper', 'setup', 'setup.js'), 'utf8');
    const staged = fs.readFileSync(path.join(unpacked, 'setup.js'), 'utf8');
    assert.equal(staged, installer.stagedSetup(ours));
    assert.deepEqual([ours.split('\n').length, staged.split('\n').filter((line, index) => line !== ours.split('\n')[index])], [staged.split('\n').length, ["import { PARTS, unpack } from './pak.js';"]]);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(unpacked, 'package.json'), 'utf8')), { type: 'module' }, 'the two scripts are ES modules, and it is said beside them');
    const command = fs.readFileSync(path.join(unpacked, 'setup.cmd'), 'utf8');
    assert.equal(command.replace(/\r\n/g, '\n'), fs.readFileSync(path.join(ROOT, 'keeper', 'setup', 'setup.cmd'), 'utf8').replace(/\r\n/g, '\n'));
    assert.equal(/[^\r]\n/.test(command), false, 'its lines end the way Windows ends them');
    assert.ok(made.length < 2 * 1024 * 1024, `without a Node.js inside it is small: ${made.length} bytes`);
  });

  test('what the packer is told: found by trying, and kept as it was found', () => {
    const told = installer.directives('C:\\work\\files', ['app.pak', 'pak.js', 'setup.cmd', 'setup.js'], 'C:\\work\\setup.exe').split('\r\n');
    // (through "cmd /c" the command is not run at all; and a quiet run without commands of its own never ends)
    for (const line of ['AppLaunched=setup.cmd', 'UserQuietInstCmd=setup.cmd', 'AdminQuietInstCmd=setup.cmd', 'TargetName=C:\\work\\setup.exe', 'SourceFiles0=C:\\work\\files\\', 'RebootMode=N', 'UseLongFileName=1']) {
      assert.ok(told.includes(line), line);
    }
    assert.deepEqual(told.filter(line => /^FILE\d+=/.test(line)), ['FILE0="app.pak"', 'FILE1="pak.js"', 'FILE2="setup.cmd"', 'FILE3="setup.js"']);
    assert.deepEqual(told.filter(line => /^%FILE\d+%=$/.test(line)), ['%FILE0%=', '%FILE1%=', '%FILE2%=', '%FILE3%=']);
    assert.equal(/^[\x20-\x7e\r\n]+$/.test(told.join('\r\n')), true, 'plain text, as the packer reads it');
  });

  test('the setup script of an installer names pak.js beside it; a script that names it otherwise is not guessed at', () => {
    assert.equal(installer.stagedSetup("import fs from 'fs';\nimport { PARTS, unpack } from '../pak.js';\nmain();\n"), "import fs from 'fs';\nimport { PARTS, unpack } from './pak.js';\nmain();\n");
    for (const odd of ['main();\n', "import { unpack } from './pak.js';\n", "import a from '../pak.js';\nimport b from '../pak.js';\n"]) {
      assert.throws(() => installer.stagedSetup(odd), /the setup script is expected to name pak\.js once/, odd);
    }
  });

  test('a Node.js goes inside only with the licence of its own version beside it; what is no Node.js does not go inside at all', () => {
    const licences = folder('licences');
    const wanted = path.join(licences, `${process.version}.txt`);
    const refusedFor = error => error instanceof installer.CannotBuild && error.message === `Чтобы положить Node.js ${process.version} внутрь установщика, рядом с ним должен ехать текст его лицензии. Сохраните файл https://raw.githubusercontent.com/nodejs/node/${process.version}/LICENSE как ${wanted}`;
    assert.throws(() => installer.build({ root: ROOT, node: process.execPath, licences }), refusedFor);
    // (the text of another version is not the text of this one)
    fs.writeFileSync(path.join(licences, 'v0.0.1.txt'), 'of another version');
    assert.throws(() => installer.build({ root: ROOT, node: process.execPath, licences }), refusedFor);
    // a file that is no program, let alone a Node.js: it is not carried, whatever licences there are
    fs.writeFileSync(wanted, 'the licence of the test');
    const noProgram = path.join(folder('programs'), 'node.exe');
    fs.writeFileSync(noProgram, 'this is no program\n');
    assert.throws(() => installer.build({ root: ROOT, node: noProgram, licences }), error => error instanceof installer.CannotBuild && error.message === `Это не Node.js, вложить его в установщик нельзя: ${noProgram}`);
    // a program that runs and ends well, and is no Node.js: what it prints is not a version of one
    // (the command processor of Windows, asked what a Node.js is asked: it prints its greeting and ends)
    assert.throws(() => installer.build({ root: ROOT, node: process.env.ComSpec, licences }), error => error instanceof installer.CannotBuild && error.message === `Это не Node.js, вложить его в установщик нельзя: ${process.env.ComSpec}`);
  });

  test('the licences the project keeps are texts of the licence of Node.js, each named by its version', () => {
    const kept = fs.readdirSync(installer.LICENCES_DIR);
    assert.ok(kept.length > 0, 'at least one: or "pack --with-node" could never be done');
    for (const name of kept) {
      assert.match(name, /^v\d+\.\d+\.\d+\.txt$/);
      const text = fs.readFileSync(path.join(installer.LICENCES_DIR, name), 'utf8');
      assert.ok(text.startsWith('Node.js is licensed for use as follows:'), name);
      assert.ok(text.length > 50000, `${name}: with the licences of what a Node.js is built of`);
    }
  });

  test('a temporary folder whose name the packer cannot read is said so, and nothing is made', () => {
    const odd = folder('временная папка');
    // (where Windows keeps a short name for such a folder, that name is used instead: then the installer is made)
    const short = spawnSync(process.env.ComSpec, ['/d', '/c', 'for', '%I', 'in', `("${odd}")`, 'do', '@echo', '%~sI'], { encoding: 'utf8', windowsVerbatimArguments: true, windowsHide: true }).stdout.trim();
    if (/^[\x20-\x7e]+$/.test(short)) {
      assert.equal(installer.build({ root: ROOT, tmp: odd }).subarray(0, 2).toString('latin1'), 'MZ');
    } else {
      assert.throws(() => installer.build({ root: ROOT, tmp: odd }), error => error instanceof installer.CannotBuild && /латинских/.test(error.message));
    }
    assert.deepEqual(fs.readdirSync(odd), [], 'what was needed for the making is gone');
  });

  /** What Windows itself has on the path of a computer nothing was installed on: its commands, and PowerShell. */
  const PATH_OF_WINDOWS = [path.join(process.env.SystemRoot || '', 'System32'), path.join(process.env.SystemRoot || '', 'System32', 'WindowsPowerShell', 'v1.0')].join(';');
  const same = (a, b) => assert.equal(fs.realpathSync.native(a).toLowerCase(), fs.realpathSync.native(b).toLowerCase());

  /**
   * A computer of the test's own: a profile of Windows with its folders, a folder for programs, a
   * port, no browsers. Before anything is run there it is made sure, by looking only, that this is
   * what a program started with its environment sees.
   * @param {string} programs the path programs are found on by their names
   */
  async function ownComputer(programs) {
    const home = folder('профиль');
    const places = foldersOf(home);
    const { dirs } = computer(folder);
    const port = await freePort();
    const env = environment(home, { TZ: 'UTC', PORT: String(port), AGENTOGRAD_PROJECTS_DIR: folder('projects'), ...dirs, PATH: programs });
    assertNobodysProfileFrom(env);
    assert.equal(browserSeenFrom(env), null);
    for (const dir of Object.values(places)) fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dirs.LOCALAPPDATA, 'Programs', 'Agentograd');
    return {
      home, places, port, env, target,
      /** what the keeper of the installed program answers to "status"; null when none runs */
      async keeperOf() {
        const status = await ask(path.join(target, 'data', 'keeper'), 'status').catch(() => null);
        if (status) for (const pid of [status.pid, ...status.programs.map(program => program.pid)]) if (pid) started.add(pid);
        return status;
      },
      /** Runs a command file of Windows as a person would by opening it, without a window, and with nobody at the keys. */
      open: file => spawnSync(process.env.ComSpec, ['/d', '/c', file], { env, cwd: path.dirname(file), encoding: 'utf8', timeout: 180000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }),
      /** The shortcuts of the profile: each starts the keeper of the installed program, by the Node.js `node`. */
      shortcutsRun(node) {
        const [onDesktop, inMenu] = inProfile(home, () => desktop.read());
        const atLogon = inProfile(home, () => autostart.read());
        for (const [found, words] of [[onDesktop, 'open'], [inMenu, 'open'], [atLogon, 'start']]) {
          assert.ok(found, words);
          same(found.target, node);
          same(found.cwd, target);
          assert.match(found.args, /^"(.+keeper\.js)" (open|start)$/);
          same(/^"(.+)"/.exec(found.args)[1], path.join(target, 'keeper.js'));
          assert.ok(found.args.endsWith(` ${words}`), found.args);
        }
        assert.deepEqual([fs.readdirSync(places.DesktopDirectory), fs.readdirSync(places.Startup)], [[LINK_NAME], [LINK_NAME]]);
      },
    };
  }

  test('opened on a computer: the program is put into the person\'s programs, set up, and runs; opened again, it is renewed; and it can be taken off', async () => {
    assert.ok(unpacked, 'the installer was made');
    // (the Node.js of these tests is the one the computer has: the first on its path)
    const { places, port, target, keeperOf, open, shortcutsRun } = await ownComputer(`${path.dirname(process.execPath)};${process.env.PATH}`);

    // ---- installed
    const first = open(path.join(unpacked, 'setup.cmd'));
    assert.equal(first.status, 0, first.stdout + first.stderr);
    assert.match(first.stdout, /Агентоград: ставлю в .*Programs\\Agentograd/);
    assert.deepEqual(filesUnder(target).filter(name => !name.startsWith('data/')), [...pak.filesOf(ROOT), 'uninstall.cmd'].sort(), 'the program, how to take it off, and nothing else');
    for (const name of ['keeper.js', 'server/config.js', 'public/index.html']) assert.ok(fs.readFileSync(path.join(target, name)).equals(fs.readFileSync(path.join(ROOT, name))), name);

    const running = await keeperOf();
    assert.ok(running, 'its keeper runs');
    assert.equal(running.programs[0].name, 'server');
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/health`)).status, 200, 'and so does its town');
    // the shortcuts are those of the installed program: its keeper, run by the Node.js of the computer
    shortcutsRun(process.execPath);

    // ---- opened again: what an older version had is gone, what the programs have saved is kept
    fs.writeFileSync(path.join(target, 'server', 'left-by-an-older-version.js'), 'x');
    fs.writeFileSync(path.join(target, 'data', 'saved-by-a-program.txt'), 'kept');
    fs.writeFileSync(path.join(target, '.env'), 'OF_THE_PERSON=kept\n');
    const again = open(path.join(unpacked, 'setup.cmd'));
    assert.equal(again.status, 0, again.stdout + again.stderr);
    assert.deepEqual([fs.existsSync(path.join(target, 'server', 'left-by-an-older-version.js')), fs.readFileSync(path.join(target, 'data', 'saved-by-a-program.txt'), 'utf8'), fs.readFileSync(path.join(target, '.env'), 'utf8')], [false, 'kept', 'OF_THE_PERSON=kept\n']);
    const renewed = await keeperOf();
    assert.ok(renewed && renewed.pid !== running.pid, 'the earlier keeper was stopped, and another runs');

    // ---- taken off: a file to open, in the folder of the program
    const off = open(path.join(target, 'uninstall.cmd'));
    assert.equal(off.status, 0, off.stdout + off.stderr);
    assert.match(off.stdout, /Агентоград убран с этого компьютера\. Его папку можно удалить: /);
    assert.equal(await keeperOf(), null);
    await assert.rejects(fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2000) }));
    assert.deepEqual([fs.readdirSync(places.DesktopDirectory), fs.readdirSync(places.Startup), fs.readdirSync(places.Programs)], [[], [], ['Startup']]);
  });

  test('with a Node.js inside: on a computer that has none, the program is installed all the same, and is run by the Node.js it brought, whose licence lies beside it', async () => {
    // (the licence of this test is a text of its own: what is tried here is that the text travels, whichever it is)
    const licences = folder('licences');
    const licence = `The licence of Node.js ${process.version}, as the test has it.\n`;
    fs.writeFileSync(path.join(licences, `${process.version}.txt`), licence);
    const made = installer.build({ root: ROOT, node: process.execPath, licences });
    const setupWithNode = path.join(folder('made'), 'Agentograd-Setup.exe');
    fs.writeFileSync(setupWithNode, made);
    const carried = folder('unpacked');
    assert.equal(spawnSync(setupWithNode, ['/Q', '/C', `/T:${carried}`], { timeout: 120000, windowsHide: true }).status, 0);
    assert.deepEqual(fs.readdirSync(carried).sort(), ['NODE-LICENSE.txt', 'app.pak', 'node.exe', 'package.json', 'pak.js', 'setup.cmd', 'setup.js']);
    assert.ok(fs.readFileSync(path.join(carried, 'node.exe')).equals(fs.readFileSync(process.execPath)), 'the Node.js that made the installer');
    assert.equal(fs.readFileSync(path.join(carried, 'NODE-LICENSE.txt'), 'utf8'), licence);

    // a computer on whose path there is no node: only what Windows itself has there
    const { places, port, env, target, keeperOf, open, shortcutsRun } = await ownComputer(PATH_OF_WINDOWS);
    assert.notEqual(spawnSync(process.env.ComSpec, ['/d', '/c', 'where', 'node'], { env, windowsHide: true }).status, 0, 'this computer has no Node.js of its own');
    const installed = open(path.join(carried, 'setup.cmd'));
    assert.equal(installed.status, 0, installed.stdout + installed.stderr);
    const own = path.join(target, 'node.exe');
    assert.deepEqual(filesUnder(target).filter(name => !name.startsWith('data/')), [...pak.filesOf(ROOT), 'NODE-LICENSE.txt', 'node.exe', 'uninstall.cmd'].sort(), 'the program, its Node.js with the licence, and how to take it off');
    assert.ok(fs.readFileSync(own).equals(fs.readFileSync(process.execPath)));
    assert.equal(fs.readFileSync(path.join(target, 'NODE-LICENSE.txt'), 'utf8'), licence);

    assert.ok(await keeperOf(), 'its keeper runs');
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/health`)).status, 200, 'and so does its town');
    // everything that starts it from now on does so by the Node.js it brought
    shortcutsRun(own);
    assert.ok(fs.readFileSync(path.join(target, 'uninstall.cmd'), 'utf8').includes(`"${own}" "%~dp0keeper.js" uninstall`));

    const off = open(path.join(target, 'uninstall.cmd'));
    assert.equal(off.status, 0, off.stdout + off.stderr);
    assert.equal(await keeperOf(), null);
    assert.deepEqual([fs.readdirSync(places.DesktopDirectory), fs.readdirSync(places.Startup), fs.readdirSync(places.Programs)], [[], [], ['Startup']]);
  });

  test('when the installing cannot be done, that is said, and the command file ends as one that failed', async () => {
    assert.ok(unpacked, 'the installer was made');
    const home = folder('профиль');
    const { dirs } = computer(folder);
    // A computer that does not say where a person's programs are kept. (All else is a computer of the
    // test's own, as above: were the installing to go on all the same, it could reach nothing real.)
    const env = environment(home, { TZ: 'UTC', PORT: String(await freePort()), AGENTOGRAD_PROJECTS_DIR: folder('projects'), ...dirs, LOCALAPPDATA: '', PATH: `${path.dirname(process.execPath)};${process.env.PATH}` });
    assertNobodysProfileFrom(env);
    const run = spawnSync(process.env.ComSpec, ['/d', '/c', path.join(unpacked, 'setup.cmd')], { env, cwd: unpacked, encoding: 'utf8', timeout: 60000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /^Этот установщик рассчитан на Windows\.\r?\n$/);
    assert.match(run.stdout, /Установка не доведена до конца: что помешало, написано выше\./);
    assert.deepEqual(fs.readdirSync(unpacked).sort(), ['app.pak', 'package.json', 'pak.js', 'setup.cmd', 'setup.js'], 'nothing was put anywhere');
  });

  test('a computer without a Node.js: said, with where to get one, and nothing is installed', () => {
    assert.ok(unpacked, 'the installer was made');
    const home = folder('профиль');
    const { dirs } = computer(folder);
    // (a path on which there is no node: only what Windows itself has there)
    const env = environment(home, { ...dirs, PATH: PATH_OF_WINDOWS });
    const run = spawnSync(process.env.ComSpec, ['/d', '/c', path.join(unpacked, 'setup.cmd')], { env, cwd: unpacked, encoding: 'utf8', timeout: 60000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    assert.equal(run.status, 1);
    assert.match(run.stdout, /не найден Node\.js[\s\S]*https:\/\/nodejs\.org/);
    assert.equal(fs.existsSync(path.join(dirs.LOCALAPPDATA, 'Programs')), false);
  });
});
