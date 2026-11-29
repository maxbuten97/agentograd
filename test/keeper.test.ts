// The keeper: what the project runs on this computer, kept running (keeper.ts and keeper/).
//   server/lifeline.ts     a program ends with whoever started it
//   keeper/supervisor.ts   starting, starting again, stopping
//   keeper/journal.ts      what the programs print, kept in files of a measure
//   keeper/control.ts      speaking to a keeper that runs in the background
//   keeper/background.ts   a program that goes on when whoever started it is gone
//   keeper/programs.ts     which programs there are
//   keeper/report.ts       the answer to "status", in words
//   keeper.ts              the keeper as a person starts it: start, stop, status, open, autostart, shortcut
// (The shortcuts themselves and the window of the town: test/shortcut.test.ts.)
//
// Nothing of whoever runs the tests is touched, whatever becomes of what is tested:
//   - the keeper is started from a copy of the project that has none of its secrets and none of its
//     data, with a folder, a home and a port of its own: the tunnel of that copy has no token to run with;
//   - its home is its profile of Windows, and Windows looks for the Startup folder, the desktop and
//     the Start menu under the profile named in the environment (testkit/profile.ts);
//   - no browser is started: the folders a browser is looked for in are the tests' own.

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

import { STOP } from '../server/lifeline.ts';
import { Supervisor, REFUSED } from '../keeper/supervisor.ts';
import { Journal } from '../keeper/journal.ts';
import { pipeOf, ask, listen, NoAnswer } from '../keeper/control.ts';
import { startInBackground } from '../keeper/background.ts';
import { PROGRAMS, programsFor, UnknownProgram } from '../keeper/programs.ts';
import { statusLines, when, codeWords } from '../keeper/report.ts';
import * as autostart from '../keeper/autostart.ts';
import * as desktop from '../keeper/desktop.ts';
import { pack, unpack } from '../keeper/pak.ts';
import * as icon from '../server/icon.ts';
import { ROOT, pause, freePort, environment, start, removeFolder } from '../testkit/programs.ts';
import { windows, foldersOf, inProfile, watchOwnShortcuts, computer, browserSeenFrom, assertNobodysProfileFrom } from '../testkit/profile.ts';
import { makeJob } from '../testkit/job.ts';
import type { ChildProcess, StdioOptions } from 'node:child_process';
import type { Standing } from '../keeper/supervisor.ts';

/** How a program the tests started has ended, and what it printed. */
type Ran = { status: number | null; stdout: string; stderr: string };

const LIFELINE = JSON.stringify(path.join(ROOT, 'server', 'lifeline.ts'));

let sandbox: string;
let folders = 0;

/**
 * What the tests of this file have started: programs, supervisors, and the processes of the keepers
 * they ran. All of it is ended when the file is done, whatever became of the tests: one that ran out
 * of time never gets to clean up after itself, and a program left running would keep the test
 * runner waiting for ever.
 */
const left = { programs: new Set<ChildProcess>(), supervisors: new Set<Supervisor>(), pids: new Set<number>() };

before(() => {
  sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'agentograd-keeper-'));
});

after(async () => {
  for (const child of left.programs) child.kill();
  await Promise.all([...left.supervisors].map(cleanUp));
  for (const pid of left.pids) end(pid);
  await removeFolder(sandbox);
});

// (the shortcuts of whoever runs the tests are as they were when the tests are over, or the suite fails)
watchOwnShortcuts();

/** A folder of the test's own. */
function folder(name = 'folder') {
  const dir = path.join(sandbox, `${name}-${++folders}`);
  fs.mkdirSync(dir);
  return dir;
}

/** Waits until something has happened; fails when it has not in time. */
async function until(happened: () => boolean | Promise<boolean>, what: string, ms = 10000) {
  for (const deadline = Date.now() + ms; !(await happened());) {
    assert.ok(Date.now() < deadline, `it did not happen in ${ms} ms: ${what}`);
    await pause(20);
  }
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return false;
  }
};

/** Ends a process, if it is still there. (What a test started is ended by the test: not by what it tests.) */
function end(pid: number) {
  try {
    process.kill(pid);
  } catch (err) {
    // (gone already)
  }
}

/** Ends whatever a supervisor still runs, however its own stopping goes. */
async function cleanUp(supervisor: Supervisor) {
  await Promise.race([supervisor.stop(), pause(3000)]);
  for (const program of supervisor.status()) if (program.pid) end(program.pid);
}

/**
 * Holds the pipe of a keeper's folder without being a keeper: to whoever connects and has said
 * something, it does what `say` says (nothing, to begin with).
 */
function holdPipe(dir: string): {held: Promise<void>, say: (socket: import('node:net').Socket) => void, close: () => Promise<void>} {
  const sockets = new Set<net.Socket>();
  // (`held` is there once the server listens, below)
  const holder = {
    say: (() => {}) as (socket: net.Socket) => void,
    close: () => new Promise<unknown>(resolve => {
      for (const socket of sockets) socket.destroy();
      server.close(resolve);
    }),
  } as { held: Promise<void>, say: (socket: import('node:net').Socket) => void, close: () => Promise<void> };
  const server = net.createServer(socket => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => sockets.delete(socket));
    // (once the question is here: whoever asks has then said all it had to say, whatever comes of it)
    socket.once('data', () => holder.say(socket));
  });
  // (elsewhere than on Windows the pipe is a file of the folder)
  fs.mkdirSync(dir, { recursive: true });
  holder.held = new Promise((resolve, reject) => server.once('error', reject).listen(pipeOf(dir), resolve));
  return holder;
}

// ---------------------------------------------------------------------------------------------
// A program ends with whoever started it
// ---------------------------------------------------------------------------------------------

describe('server/lifeline.ts: a program ends with whoever started it', () => {
  /** A program that would run for ever; it writes a line when it is told to stop, and ends. */
  function program(dir: string) {
    const file = path.join(dir, 'program.js');
    fs.writeFileSync(file, `
      const { endWithStarter } = require(${LIFELINE});
      endWithStarter(() => { console.log('stopping'); process.exit(0); });
      console.log(typeof process.send === 'function' ? 'started over a channel' : 'started by hand');
      setInterval(() => {}, 1000).unref();
      if (process.argv[2] === 'forever') setInterval(() => {}, 1000);
    `);
    return file;
  }
  const started = (t: test.TestContext, file: string, args: string[], stdio: StdioOptions) => {
    const child = spawn(process.execPath, [file, ...args], { stdio, windowsHide: true });
    left.programs.add(child);
    t.after(() => child.kill());
    let printed = '';
    child.stdout!.on('data', chunk => { printed += chunk; });
    return { child, printed: () => printed, ended: new Promise<number | null>(resolve => child.once('exit', resolve)) };
  };

  test('it stops in good order when its starter says so', async t => {
    const run = started(t, program(folder()), ['forever'], ['ignore', 'pipe', 'ignore', 'ipc']);
    await until(() => run.printed().includes('started over a channel'), 'the program started');
    run.child.send(STOP);
    assert.equal(await run.ended, 0);
    assert.match(run.printed(), /stopping/);
  });

  test('it ends when its starter is gone: the channel closes, and nobody is left to stop it', async t => {
    const run = started(t, program(folder()), ['forever'], ['ignore', 'pipe', 'ignore', 'ipc']);
    await until(() => run.printed().includes('started over a channel'), 'the program started');
    run.child.disconnect();
    assert.equal(await run.ended, 0);
    assert.match(run.printed(), /stopping/);
  });

  test('other things said over the channel stop nothing', async t => {
    const run = started(t, program(folder()), ['forever'], ['ignore', 'pipe', 'ignore', 'ipc']);
    await until(() => run.printed().includes('started over a channel'), 'the program started');
    for (const said of ['stop', 'SHUTDOWN', { ask: STOP }, [STOP], 0, null]) run.child.send(said as never);
    await pause(300);
    assert.equal(run.child.exitCode, null, 'it is still running');
    run.child.send(STOP);
    assert.equal(await run.ended, 0);
  });

  test('a program started by hand has nobody to end with', async t => {
    const run = started(t, program(folder()), [], ['ignore', 'pipe', 'ignore']);
    assert.equal(await run.ended, 0, 'it ends when it has nothing left to do, as it would without the lifeline');
    assert.match(run.printed(), /started by hand/);
    assert.doesNotMatch(run.printed(), /stopping/);
  });
});

// ---------------------------------------------------------------------------------------------
// Starting, starting again, stopping
// ---------------------------------------------------------------------------------------------

describe('keeper/supervisor.ts: programs are kept running', () => {
  /** What the programs of these tests are: each a small script that counts its starts in a file beside it. */
  const SCRIPTS = {
    stays: "console.log('up'); process.on('message', said => { if (said === 'shutdown') { console.log('bye'); process.exit(0); } }); setInterval(() => {}, 1000);",
    stubborn: "console.log('up'); process.on('message', () => {}); setInterval(() => {}, 1000);",
    fails: "console.error('cannot go on'); process.exit(1);",
    // (ends the way Windows ends a program that reached for memory that is not its own)
    crashes: 'process.exit(-1073741819);',
    refuses: "console.error('no settings'); process.exit(2);",
    lasts: 'setTimeout(() => process.exit(7), 400);',
    once: "if (require('fs').readFileSync(__filename + '.starts', 'utf8').length < 2) process.exit(1); console.log('up'); process.on('message', () => process.exit(0)); setInterval(() => {}, 1000);",
    // (told to stop, it lets go of its starter at once and then takes a while over what it has to save)
    saves: "console.log('up'); process.on('message', () => { process.disconnect(); setTimeout(() => { console.log('saved'); process.exit(0); }, 400); }); setInterval(() => {}, 1000);",
  };

  function programs(dir: string, names: string[]) {
    return names.map(name => {
      const file = path.join(dir, `${name}.js`);
      fs.writeFileSync(file, `require('fs').appendFileSync(__filename + '.starts', '.');\n${SCRIPTS[name as keyof typeof SCRIPTS]}`);
      return { name, title: name.toUpperCase(), command: process.execPath, args: [file] };
    });
  }
  const startsOf = (dir: string, name: string) => (fs.existsSync(path.join(dir, `${name}.js.starts`)) ? fs.readFileSync(path.join(dir, `${name}.js.starts`), 'utf8').length : 0);

  /** A supervisor over the named programs, with what it heard and said. */
  function supervise(names: string[], pace = {}) {
    const dir = folder('programs');
    const heard: string[] = [];
    const said: Array<{ text: string; status: Standing[]; at: number }> = [];
    const supervisor = new Supervisor({
      programs: programs(dir, names),
      cwd: dir,
      heard: (name, line) => heard.push(`${name}: ${line}`),
      say: text => {
        // (how each program stands at the moment something is said about one)
        said.push({ text, status: supervisor.status(), at: Date.now() });
      },
      pace: { retryMs: 60, retryMaxMs: 240, steadyMs: 60e3, stopMs: 400, ...pace },
    });
    left.supervisors.add(supervisor);
    const of = (name: string) => supervisor.status().find(program => program.name === name);
    return { dir, supervisor, heard, said, of };
  }

  test('each is started, and what it prints is handed on', async t => {
    const { supervisor, heard, of } = supervise(['stays', 'refuses']);
    t.after(() => cleanUp(supervisor));
    assert.deepEqual(supervisor.status().map(program => [program.name, program.state, program.starts]), [['stays', 'stopped', 0], ['refuses', 'stopped', 0]]);
    supervisor.start();
    await until(() => heard.includes('stays: up') && heard.includes('refuses: no settings'), 'both printed their lines');
    const stays = of('stays')!;
    assert.deepEqual([stays.title, stays.state, stays.starts, stays.exitCode, stays.retryAt], ['STAYS', 'running', 1, null, null]);
    assert.ok(alive(stays.pid!), 'its process runs');
    assert.ok(Date.now() - stays.since! < 10000);
  });

  test('a program that refuses its settings (code 2) is left alone: starting it again would change nothing', async t => {
    const { dir, supervisor, said, of } = supervise(['refuses']);
    t.after(() => cleanUp(supervisor));
    supervisor.start();
    await until(() => of('refuses')!.state === 'refused', 'the refusal was noticed');
    assert.equal(REFUSED, 2);
    assert.deepEqual([of('refuses')!.exitCode, of('refuses')!.pid, of('refuses')!.retryAt, of('refuses')!.since], [2, null, null, null]);
    assert.equal(said.length, 1);
    assert.match(said[0].text, /^REFUSES: программа не принимает свои настройки \(код 2\)/);
    await pause(400);
    assert.equal(startsOf(dir, 'refuses'), 1, 'it was not started again');
  });

  test('a program that stops by itself is started again, after a pause that doubles while it keeps stopping at once', async t => {
    const { dir, supervisor, said, of } = supervise(['fails']);
    t.after(() => cleanUp(supervisor));
    supervisor.start();
    await until(() => said.length >= 5, 'it stopped five times');
    await supervisor.stop();
    // the pause that was set each time: how far ahead the next start was put
    const pauses = said.slice(0, 5).map(({ status, at }) => status[0].retryAt! - at);
    assert.deepEqual(pauses.map(ms => Math.round(ms / 10) * 10), [60, 120, 240, 240, 240], 'doubled up to the longest pause, and no further');
    for (const { text, status } of said.slice(0, 5)) {
      assert.match(text, /^FAILS: перестала работать \(код 1\)\. Запущу снова через \d+ с\.$/);
      assert.deepEqual([status[0].state, status[0].exitCode, status[0].pid], ['waiting', 1, null]);
    }
    assert.ok(startsOf(dir, 'fails') >= 5);
    assert.equal(of('fails')!.state, 'stopped');
  });

  test('once it has stayed up for a while the pauses begin anew: what stops it then is another trouble', async t => {
    // (a program that runs for 0.4 s each time: that is "a while" for this supervisor)
    const { supervisor, said } = supervise(['lasts'], { steadyMs: 200 });
    t.after(() => cleanUp(supervisor));
    supervisor.start();
    await until(() => said.length >= 3, 'it stopped three times', 20000);
    await supervisor.stop();
    assert.deepEqual(said.slice(0, 3).map(({ status, at }) => Math.round((status[0].retryAt! - at) / 10) * 10), [60, 60, 60]);
    assert.match(said[0].text, /\(код 7\)/);
  });

  test('a program that fails at first and then stays is running in the end, and its restarts are counted', async t => {
    const { supervisor, heard, of } = supervise(['once']);
    t.after(() => cleanUp(supervisor));
    supervisor.start();
    await until(() => heard.includes('once: up'), 'the second start stayed');
    assert.deepEqual([of('once')!.state, of('once')!.starts, of('once')!.retryAt], ['running', 2, null]);
  });

  test('a program that cannot be started at all is a program that stopped: it is tried again', async t => {
    const dir = folder('programs');
    // Node tells of such a program in two ways: of a file that is not there a moment later, of a file
    // that is no program at once (on Windows). To the keeper they are one.
    const noProgram = path.join(dir, 'no-program.exe');
    fs.writeFileSync(noProgram, 'this is no program\n');
    for (const command of [path.join(dir, 'no-such-program.exe'), noProgram]) {
      const said: string[] = [];
      const supervisor = new Supervisor({
        programs: [{ name: 'ghost', title: 'GHOST', command, args: [] }],
        cwd: dir, heard: () => {}, say: text => said.push(text), pace: { retryMs: 60, retryMaxMs: 60 },
      });
      left.supervisors.add(supervisor);
      t.after(() => cleanUp(supervisor));
      supervisor.start();
      await until(() => said.length >= 3, `it was tried three times: ${command}`);
      for (const text of said.slice(0, 3)) assert.match(text, /^GHOST: не запустилась \(.+\)\. Запущу снова через \d+ с\.$/);
      const [ghost] = supervisor.status();
      assert.ok(ghost.state === 'waiting' || ghost.state === 'running', ghost.state);
      assert.deepEqual([ghost.exitCode, ghost.starts >= 3], [null, true]);
      await supervisor.stop();
      assert.deepEqual([supervisor.status()[0].state, supervisor.status()[0].pid, supervisor.status()[0].retryAt], ['stopped', null, null]);
    }
  });

  test('a program that crashed: the code Windows gave it is said the way Windows writes such codes', { skip: !windows && 'elsewhere a code is one byte' }, async t => {
    const { supervisor, said } = supervise(['crashes']);
    t.after(() => cleanUp(supervisor));
    supervisor.start();
    await until(() => said.length >= 1, 'its end was noticed');
    assert.match(said[0].text, /^CRASHES: перестала работать \(код 0xC0000005\)\. Запущу снова через \d+ с\.$/);
    assert.equal(said[0].status[0].exitCode, 3221225477, 'the code itself is kept as a number');
  });

  test('a program that is ended from outside is started again like one that stopped, and the keeper says how it ended', async t => {
    const { supervisor, heard, said, of } = supervise(['stays']);
    t.after(() => cleanUp(supervisor));
    supervisor.start();
    await until(() => heard.includes('stays: up'), 'it runs');
    const first = of('stays')!.pid;
    process.kill(first!, 'SIGKILL');
    await until(() => said.length === 1, 'its end was noticed');
    // Windows has no signals: a program that is ended there from outside ends with a code, like one that stopped by itself
    assert.match(said[0].text, windows ? /^STAYS: перестала работать \(код 1\)\. Запущу снова через \d+ с\.$/ : /^STAYS: перестала работать \(сигнал SIGKILL\)\. Запущу снова через \d+ с\.$/);
    assert.deepEqual([said[0].status[0].state, said[0].status[0].exitCode, said[0].status[0].pid], ['waiting', windows ? 1 : null, null]);
    await until(() => heard.filter(line => line === 'stays: up').length === 2, 'it runs again');
    assert.deepEqual([of('stays')!.state, of('stays')!.starts, of('stays')!.retryAt], ['running', 2, null]);
    assert.ok(of('stays')!.pid !== first && alive(of('stays')!.pid!), 'as another process');
  });

  test('stopping: each is asked to stop and does; one that does not is ended; nothing is started again', async t => {
    const { dir, supervisor, heard, of } = supervise(['stays', 'stubborn', 'fails', 'refuses']);
    t.after(() => cleanUp(supervisor));
    supervisor.start();
    // (the one that fails is waiting for its next start, which is due sooner than the stopping below is over)
    await until(() => heard.includes('stays: up') && heard.includes('stubborn: up') && of('refuses')!.state === 'refused' && of('fails')!.state === 'waiting', 'everything is as it will be');
    const pids = [of('stays')!.pid!, of('stubborn')!.pid!];
    const startedFails = startsOf(dir, 'fails');

    const began = Date.now();
    await supervisor.stop();
    const took = Date.now() - began;
    assert.ok(heard.includes('stays: bye'), 'the one that listens stopped by itself, in good order');
    assert.ok(took >= 350 && took < 5000, `the one that does not was given its time, and no more: ${took} ms`);
    for (const pid of pids) assert.equal(alive(pid), false, `process ${pid} is gone`);
    assert.deepEqual(supervisor.status().map(program => [program.name, program.state, program.pid, program.retryAt]), [
      ['stays', 'stopped', null, null], ['stubborn', 'stopped', null, null], ['fails', 'stopped', null, null], ['refuses', 'refused', null, null],
    ]);
    await pause(600);
    assert.equal(startsOf(dir, 'fails'), startedFails, 'the one that was waiting to be started again is not started');
    assert.equal(startsOf(dir, 'stays'), 1);
    // (stopping twice is stopping once)
    await supervisor.stop();
  });

  test('started anew: a program that runs is stopped in good order first, one that refused or waits is simply started; each as it is described now', async t => {
    const { dir, supervisor, heard, said, of } = supervise(['stays', 'refuses', 'fails', 'stubborn'], { retryMs: 60e3 });
    t.after(() => cleanUp(supervisor));
    supervisor.start();
    await until(() => heard.includes('stays: up') && heard.includes('stubborn: up') && of('refuses')!.state === 'refused' && of('fails')!.state === 'waiting', 'everything is as it will be');
    const before = { stays: of('stays')!.pid!, stubborn: of('stubborn')!.pid! };

    // what each is to be from now on: the one that refused has its settings now (it is another program by the same name)
    const settled = path.join(dir, 'settled.js');
    fs.writeFileSync(settled, "console.log('settled'); process.on('message', () => process.exit(0)); setInterval(() => {}, 1000);");
    const now = (name: string) => supervisor.entries.find(entry => entry.spec.name === name)!.spec;
    const began = Date.now();
    const restarted = await supervisor.restart([
      now('stays'),
      { ...now('refuses'), args: [settled] },
      now('fails'),
      now('stubborn'),
      { name: 'stranger', title: 'STRANGER', command: process.execPath, args: [settled] },
    ]);
    const took = Date.now() - began;
    assert.deepEqual(restarted, ['stays', 'refuses', 'fails', 'stubborn'], 'those it keeps: a program it was never given is none of its business');
    assert.equal(supervisor.status().length, 4);
    assert.ok(heard.includes('stays: bye'), 'the one that listens stopped by itself, in good order');
    assert.ok(took >= 350 && took < 5000, `the one that does not was given its time, and no more: ${took} ms`);
    for (const pid of Object.values(before)) assert.equal(alive(pid), false, `process ${pid} is gone`);

    await until(() => heard.filter(line => line === 'stays: up').length === 2 && heard.includes('refuses: settled') && heard.filter(line => line === 'stubborn: up').length === 2, 'they run again');
    assert.deepEqual([of('stays')!.state, of('stays')!.starts, of('refuses')!.state, of('refuses')!.starts, of('stubborn')!.state], ['running', 2, 'running', 2, 'running']);
    assert.ok(of('stays')!.pid !== before.stays && alive(of('stays')!.pid!));
    // (the one that fails was started at once, not after the minute its pause had left; and fails again)
    await until(() => startsOf(dir, 'fails') === 2 && of('fails')!.state === 'waiting', 'the one that waited was started at once');
    // (its pauses begin anew: the first one of this supervisor is a minute, the one it had come to was a quarter of a second)
    await pause(700);
    assert.equal(startsOf(dir, 'fails'), 2, 'what stopped it before is not what stops it now');
    assert.equal(said.some(({ text }) => /^(STAYS|STUBBORN): перестала работать/.test(text)), false, 'a program that was told to end has not "stopped working"');
    assert.equal(said.filter(({ text }) => text.startsWith('REFUSES:')).length, 1, 'nothing new is said of the one that refused: it runs now');
  });

  test('a program that is saving is not hurried by being told to end a second time: it is told once, and given its time once', async t => {
    for (const again of ['stop', 'restart']) {
      const { supervisor, heard, of } = supervise(['saves'], { stopMs: 3000 });
      t.after(() => cleanUp(supervisor));
      supervisor.start();
      await until(() => heard.includes('saves: up'), 'it runs');
      const pid = of('saves')!.pid!;
      const first = supervisor.stop();
      await pause(100);
      // (it has let go of its starter by now, and is not done yet: whoever cannot tell it anything must not end it for that)
      assert.ok(alive(pid), 'it is still saving');
      const second = again === 'stop' ? supervisor.stop() : supervisor.restart([supervisor.entries[0].spec]);
      await Promise.all([first, second]);
      assert.ok(heard.includes('saves: saved'), `${again}: it was let finish what it was saving`);
      assert.deepEqual([of('saves')!.state, alive(pid)], ['stopped', false]);
    }
  });

  test('a program is not handed the variables of the environment that are not its own to take', async t => {
    const dir = folder('programs');
    const file = path.join(dir, 'tells.js');
    fs.writeFileSync(file, 'console.log(JSON.stringify([process.env.PORT || null, process.env.HOST || null, process.env.KEPT || null])); process.on("message", () => process.exit(0)); setInterval(() => {}, 1000);');
    const heard: string[] = [];
    const spec = (name: string) => ({ name, title: name.toUpperCase(), command: process.execPath, args: [file] });
    const supervisor = new Supervisor({
      programs: [spec('all'), { ...spec('less'), without: ['PORT', 'HOST'] }],
      cwd: dir,
      env: { ...environment(folder('home')), PORT: '4747', HOST: 'town.example', KEPT: 'yes' },
      heard: (name, line) => heard.push(`${name}: ${line}`),
      say: () => {},
      pace: { stopMs: 400 },
    });
    left.supervisors.add(supervisor);
    t.after(() => cleanUp(supervisor));
    supervisor.start();
    await until(() => heard.length === 2, 'both told what they found');
    assert.deepEqual(heard.sort(), ['all: ["4747","town.example","yes"]', 'less: [null,null,"yes"]']);
    // started anew, it is left out again; and with another description, by that one
    await supervisor.restart([{ ...spec('less'), without: ['KEPT'] }]);
    await until(() => heard.length === 3, 'it told again');
    assert.equal(heard[2], 'less: ["4747","town.example",null]');
  });

  test('two askings to start a program anew, at once: it is started twice in turn, never as two at a time', async t => {
    const { dir, supervisor, heard, of } = supervise(['stays']);
    t.after(() => cleanUp(supervisor));
    supervisor.start();
    await until(() => heard.includes('stays: up'), 'it runs');
    const spec = supervisor.entries[0].spec;
    const both = await Promise.all([supervisor.restart([spec]), supervisor.restart([spec])]);
    assert.deepEqual(both, [['stays'], ['stays']]);
    await until(() => heard.filter(line => line === 'stays: up').length === 3, 'it was started three times in all');
    assert.equal(startsOf(dir, 'stays'), 3);
    assert.equal(heard.filter(line => line === 'stays: bye').length, 2, 'and stopped in good order twice');
    assert.deepEqual([of('stays')!.state, of('stays')!.starts], ['running', 3]);
  });

  test('a supervisor that is stopping starts nothing anew; one that was asked to start anew a program that cannot be started is not kept waiting', async t => {
    const { dir, supervisor, heard, of } = supervise(['stays']);
    t.after(() => cleanUp(supervisor));
    supervisor.start();
    await until(() => heard.includes('stays: up'), 'it runs');
    const spec = supervisor.entries[0].spec;
    const stopped = supervisor.stop();
    assert.deepEqual(await supervisor.restart([spec]), ['stays']);
    await stopped;
    await pause(300);
    assert.deepEqual([of('stays')!.state, startsOf(dir, 'stays')], ['stopped', 1]);

    // a program that turns out never to have started ends without the word a started one ends with
    const ghost = new Supervisor({ programs: [{ name: 'ghost', title: 'GHOST', command: path.join(dir, 'no-such-program.exe'), args: [] }], cwd: dir, heard: () => {}, say: () => {}, pace: { retryMs: 60e3, stopMs: 60e3 } });
    left.supervisors.add(ghost);
    t.after(() => cleanUp(ghost));
    ghost.start();
    const again = ghost.restart([ghost.entries[0].spec]);
    assert.deepEqual(await Promise.race([again, pause(5000).then(() => 'kept waiting')]), ['ghost']);
  });
});

// ---------------------------------------------------------------------------------------------
// The journals
// ---------------------------------------------------------------------------------------------

describe('keeper/journal.ts: what the programs print is kept, in files of a measure', () => {
  const at = new Date(2026, 10, 24, 15, 8, 1);

  test('a line goes into the file of its program, with the moment it was written', () => {
    const dir = path.join(folder('journal'), 'logs', 'deeper');
    const journal = new Journal(dir, { now: () => at });
    journal.write('server', 'Агентоград: http://localhost:4747');
    journal.write('server', '');
    journal.write('collector', 'На связи.');
    assert.equal(journal.fileOf('server'), path.join(dir, 'server.log'));
    assert.equal(fs.readFileSync(journal.fileOf('server'), 'utf8'), '2026-11-24 15:08:01 Агентоград: http://localhost:4747\n2026-11-24 15:08:01 \n');
    assert.equal(fs.readFileSync(journal.fileOf('collector'), 'utf8'), '2026-11-24 15:08:01 На связи.\n');
    assert.deepEqual(fs.readdirSync(dir).sort(), ['collector.log', 'server.log']);
  });

  test('a file that has reached its measure is put aside and begun anew; only one is kept aside', () => {
    const dir = folder('journal');
    const line = 'я'.repeat(40); // 80 bytes, and 21 more for the moment, the space after it and the line break
    const journal = new Journal(dir, { maxBytes: 303, now: () => at });
    const sizes = () => Object.fromEntries(fs.readdirSync(dir).sort().map(name => [name, fs.statSync(path.join(dir, name)).size]));
    for (let i = 0; i < 3; i++) journal.write('server', line);
    assert.deepEqual(sizes(), { 'server.log': 303 }, 'exactly its measure: still one file');
    journal.write('server', 'the fourth');
    assert.deepEqual(Object.keys(sizes()), ['server.log', 'server.log.1']);
    assert.equal(fs.readFileSync(path.join(dir, 'server.log'), 'utf8'), '2026-11-24 15:08:01 the fourth\n');
    assert.equal(sizes()['server.log.1'], 303);
    for (let i = 0; i < 3; i++) journal.write('server', line);
    assert.match(fs.readFileSync(path.join(dir, 'server.log.1'), 'utf8'), /the fourth/, 'the file put aside before is dropped');
    assert.deepEqual(Object.keys(sizes()), ['server.log', 'server.log.1']);
    for (const size of Object.values(sizes())) assert.ok(size <= 303);
    // a line longer than the measure has a file to itself, rather than being lost
    journal.write('long', 'x'.repeat(1000));
    journal.write('long', 'after');
    assert.equal(fs.readFileSync(path.join(dir, 'long.log'), 'utf8'), '2026-11-24 15:08:01 after\n');
  });

  test('a keeper that starts again goes on with the files it finds', () => {
    const dir = folder('journal');
    new Journal(dir, { maxBytes: 100, now: () => at }).write('server', 'x'.repeat(60));
    const again = new Journal(dir, { maxBytes: 100, now: () => at });
    again.write('server', 'next');
    assert.deepEqual(fs.readdirSync(dir).sort(), ['server.log', 'server.log.1'], 'what was written before counts towards the measure');
    assert.equal(fs.readFileSync(path.join(dir, 'server.log'), 'utf8'), '2026-11-24 15:08:01 next\n');
  });

  test('a file that is removed or emptied while the keeper runs is begun anew: what counts is what the file holds', () => {
    const dir = folder('journal');
    const journal = new Journal(dir, { maxBytes: 100, now: () => at });
    const files = () => Object.fromEntries(fs.readdirSync(dir).sort().map(name => [name, fs.readFileSync(path.join(dir, name), 'utf8')]));
    const long = 'x'.repeat(60); // 81 of the 100 bytes, with the moment before it
    journal.write('server', long);
    fs.rmSync(journal.fileOf('server'));
    journal.write('server', 'after it was removed');
    assert.deepEqual(files(), { 'server.log': '2026-11-24 15:08:01 after it was removed\n' }, 'there was nothing to put aside');
    journal.write('server', long);
    assert.deepEqual(files(), { 'server.log': `2026-11-24 15:08:01 ${long}\n`, 'server.log.1': '2026-11-24 15:08:01 after it was removed\n' });
    // emptied by hand: it goes on in the same file, and what was put aside before is not dropped for an empty one
    fs.writeFileSync(journal.fileOf('server'), '');
    journal.write('server', 'after it was emptied');
    assert.deepEqual(files(), { 'server.log': '2026-11-24 15:08:01 after it was emptied\n', 'server.log.1': '2026-11-24 15:08:01 after it was removed\n' });
  });
});

// ---------------------------------------------------------------------------------------------
// Speaking to a keeper in the background
// ---------------------------------------------------------------------------------------------

/**
 * Who talks over the pipe in these tests: a pipe hands over any question and any answer, and the tests of
 * the pipe itself ask it questions of their own making (the keeper's own are `Answers` of keeper/control.ts).
 */
type MadeUp = Record<string, Record<string, unknown>>;

describe('keeper/control.ts: a keeper in the background is spoken to over a pipe that it alone holds', () => {
  const close = (server: net.Server) => new Promise(resolve => server.close(resolve));

  test('what is asked is answered; what was answered is known to the keeper', async t => {
    const dir = folder('state');
    const asked: string[] = [];
    const answered: string[] = [];
    const server = await listen<MadeUp>(dir, async question => {
      asked.push(question);
      if (question === 'status') return { pid: 42, programs: [{ name: 'server', title: 'городок' }] };
      if (question === 'slow') return new Promise<Record<string, unknown>>(resolve => setTimeout(() => resolve({ slow: true }), 100));
      if (question === 'broken') throw new Error('что-то сломалось');
      return { error: 'unknown' };
    }, question => answered.push(question));
    t.after(() => close(server));
    assert.deepEqual(await ask(dir, 'status'), { pid: 42, programs: [{ name: 'server', title: 'городок' }] });
    assert.deepEqual(await ask<MadeUp>(dir, 'slow'), { slow: true });
    assert.deepEqual(await ask<MadeUp>(dir, 'anything else'), { error: 'unknown' });
    assert.deepEqual(await ask<MadeUp>(dir, 'broken'), { error: 'что-то сломалось' }, 'a keeper that fails to answer says so, and goes on');
    assert.deepEqual(asked, ['status', 'slow', 'anything else', 'broken']);
    await until(() => answered.length === 4, 'the keeper was told of every answer');
    assert.deepEqual(answered, asked);
    assert.deepEqual(await ask(dir, 'status'), { pid: 42, programs: [{ name: 'server', title: 'городок' }] }, 'and still answers');
  });

  test('what else a question says is handed over with it; a question never overrides what it is a question of', async t => {
    const dir = folder('state');
    const heard: Array<[string, Record<string, unknown>]> = [];
    const server = await listen<MadeUp>(dir, (question, said) => {
      heard.push([question, said]);
      return { ok: true };
    });
    t.after(() => close(server));
    await ask(dir, 'restart', 20000, { programs: ['tunnel', 'collector'] });
    await ask(dir, 'status');
    await ask(dir, 'restart', 20000, { ask: 'stop', programs: ['server'] });
    assert.deepEqual(heard, [
      ['restart', { programs: ['tunnel', 'collector'], ask: 'restart' }],
      ['status', { ask: 'status' }],
      ['restart', { programs: ['server'], ask: 'restart' }],
    ]);
    // (a question that is JSON, but no object: it asks nothing, and says nothing else)
    const raw = (line: string) => new Promise(resolve => {
      const socket = net.connect(pipeOf(dir), () => socket.write(`${line}\n`));
      socket.setEncoding('utf8').on('data', () => {}).on('end', resolve);
    });
    for (const line of ['["restart"]', '"restart"', 'null', '7']) await raw(line);
    assert.deepEqual(heard.slice(3), [['', {}], ['', {}], ['', {}], ['', {}]]);
  });

  test('the folder a keeper of this copy of the program is found by: data/keeper beside the program, or the one the environment names', () => {
    const run = (env: { AGENTOGRAD_KEEPER_DIR: string; }) => spawnSync(process.execPath, ['-p', `require(${JSON.stringify(path.join(ROOT, 'keeper', 'control.ts'))}).stateDir()`], { env: { ...process.env, ...env }, cwd: os.tmpdir(), encoding: 'utf8' }).stdout.trim();
    assert.equal(run({ AGENTOGRAD_KEEPER_DIR: '' }), path.join(ROOT, 'data', 'keeper'));
    const other = folder('elsewhere');
    assert.equal(run({ AGENTOGRAD_KEEPER_DIR: other }), other);
    assert.equal(run({ AGENTOGRAD_KEEPER_DIR: path.join(other, 'a', '..') }), other, 'written in full, however it was given');
  });

  test('no keeper: nobody answers', async () => {
    assert.equal(await ask(folder('state'), 'status'), null);
    assert.equal(await ask(path.join(sandbox, 'no', 'such', 'folder'), 'stop'), null);
  });

  test('a pipe that is held by something that does not answer as a keeper does is not "no keeper": that is told', async t => {
    const dir = folder('state');
    const holder = holdPipe(dir);
    t.after(() => holder.close());
    await holder.held;
    const notAnswered = (how: RegExp) => (error: unknown) => error instanceof NoAnswer && how.test(error.message);

    holder.say = socket => socket.end('all is well\n');
    await assert.rejects(ask(dir, 'status'), notAnswered(/^ответил не так, как отвечает смотритель$/));
    holder.say = socket => socket.end();
    await assert.rejects(ask(dir, 'stop'), notAnswered(/^ответил не так, как отвечает смотритель$/));
    // (broken off: whoever asks hears the end of it, or the break itself; either way it has no answer)
    holder.say = socket => socket.destroy();
    await assert.rejects(ask(dir, 'status'), notAnswered(/^(ответил не так|связь с ним оборвалась)/));
    holder.say = () => {};
    const began = Date.now();
    await assert.rejects(ask(dir, 'status', 200), notAnswered(/^не ответил вовремя$/));
    assert.ok(Date.now() - began < 5000, 'it is waited for as long as was said, and no longer');
  });

  test('one folder, one keeper: the pipe of a folder that has a keeper is taken; another folder has another pipe', async t => {
    const [one, other] = [folder('state'), folder('state')];
    const first = await listen<MadeUp>(one, () => ({ who: 'first' }));
    t.after(() => close(first));
    await assert.rejects(listen<MadeUp>(one, () => ({ who: 'second' })), error => (error as NodeJS.ErrnoException).code === 'EADDRINUSE');
    assert.deepEqual(await ask(one, 'status'), { who: 'first' });
    const elsewhere = await listen<MadeUp>(other, () => ({ who: 'elsewhere' }));
    t.after(() => close(elsewhere));
    assert.deepEqual(await ask(other, 'status'), { who: 'elsewhere' });
    assert.notEqual(pipeOf(one), pipeOf(other));
    // the same folder, however it is written: with a detour, with a slash after it, from where this program stands
    for (const written of [`${one}${path.sep}.${path.sep}x${path.sep}..`, `${one}${path.sep}`, path.relative(process.cwd(), one)]) {
      assert.notEqual(written, one);
      assert.equal(pipeOf(written), pipeOf(one), written);
    }
    // …and through a link to it
    const linked = path.join(folder('links'), 'the same folder');
    fs.symlinkSync(one, linked, windows ? 'junction' : 'dir');
    assert.equal(pipeOf(linked), pipeOf(one), 'through a link');
    assert.deepEqual(await ask(linked, 'status'), { who: 'first' }, 'whoever comes through the link finds the keeper of the folder');
    if (windows) {
      assert.equal(pipeOf(one), pipeOf(one.toUpperCase()), 'Windows takes names in either case for one');
      assert.match(pipeOf(one), /^\\\\\.\\pipe\\agentograd-keeper-[0-9a-f]{16}$/);
      // …and by the short name Windows keeps beside a long one, where it keeps such names
      const long = fs.realpathSync.native(folder('a folder with a long name'));
      const asked = spawnSync(process.env.ComSpec!, ['/d', '/c', 'for', '%I', 'in', `("${long}")`, 'do', '@echo', '%~sI'], { encoding: 'utf8', windowsVerbatimArguments: true, windowsHide: true });
      const short = asked.stdout.trim();
      if (short && short !== long && fs.existsSync(short)) {
        assert.equal(pipeOf(short), pipeOf(long), `${short} and ${long} are one folder`);
      }
    }
    // (a folder that is not there has no keeper, however it is written: its pipe is nobody's)
    assert.equal(await ask(path.join(one, 'no', 'such', 'folder'), 'status'), null);
    // once the keeper is gone its folder is free again
    await close(first);
    const next = await listen<MadeUp>(one, () => ({ who: 'next' }));
    t.after(() => close(next));
    assert.deepEqual(await ask(one, 'status'), { who: 'next' });
  });

  test('what is no question is asked nothing of; a question without an end is not waited for', async t => {
    const dir = folder('state');
    const asked: string[] = [];
    const server = await listen<MadeUp>(dir, question => {
      asked.push(question);
      return { asked: question };
    });
    t.after(() => close(server));
    const raw = (text: string) => new Promise<string>((resolve, reject) => {
      const socket = net.connect(pipeOf(dir));
      let reply = '';
      socket.setEncoding('utf8');
      socket.on('connect', () => socket.write(text));
      socket.on('data', chunk => { reply += chunk; });
      socket.on('close', () => resolve(reply));
      socket.on('error', reject);
    });
    for (const junk of ['not json\n', '{"ask": 5}\n', '[]\n', '{"other": "status"}\n', 'null\n']) {
      assert.deepEqual(JSON.parse(await raw(junk)), { asked: '' }, junk);
    }
    assert.equal(await raw('x'.repeat(5000)), '', 'a line that does not end is cut off');
    // only the first line of what is sent is a question
    assert.deepEqual(JSON.parse(await raw('{"ask":"one"}\n{"ask":"two"}\n')), { asked: 'one' });
    assert.deepEqual(asked, ['', '', '', '', '', 'one']);
  });
});

// ---------------------------------------------------------------------------------------------
// Which programs there are, and how the keeper tells of them
// ---------------------------------------------------------------------------------------------

describe('keeper/programs.ts and keeper/report.ts', () => {
  test('the programs of the project by name: all of them, or those that are named, each once and in one order', () => {
    const root = folder('root');
    const node = 'C:\\node\\node.exe';
    const named = (names: string[]) =>programsFor(names, { root, node }).map(program => program.name);
    assert.deepEqual(Object.keys(PROGRAMS), ['server', 'tunnel', 'collector']);
    assert.deepEqual(named([]), ['server', 'tunnel', 'collector']);
    assert.deepEqual(named(['collector', 'server']), ['server', 'collector']);
    assert.deepEqual(named(['tunnel', 'tunnel']), ['tunnel']);
    assert.deepEqual(programsFor(['server'], { root, node }), [{ name: 'server', title: 'городок', command: node, args: ['server.ts'] }]);
    for (const wrong of [['relay'], ['server', 'bot'], ['Server'], [''], ['constructor'], ['__proto__'], ['toString']]) {
      assert.throws(() => programsFor(wrong, { root, node }), error => error instanceof UnknownProgram && error.message.includes('server, tunnel, collector'), JSON.stringify(wrong));
    }
  });

  test('the file of secrets is named only to the program that needs it, and only where it exists', () => {
    const root = folder('root');
    const args = () => Object.fromEntries(programsFor([], { root, node: 'node' }).map(program => [program.name, program.args]));
    assert.deepEqual(args(), { server: ['server.ts'], tunnel: ['tunnel.ts'], collector: ['collector.ts'] }, 'node refuses to start with a file that is not there');
    fs.writeFileSync(path.join(root, '.env'), '');
    assert.deepEqual(args(), { server: ['server.ts'], tunnel: ['--env-file=.env', 'tunnel.ts'], collector: ['collector.ts'] });
  });

  test('the answer to "status", in words', () => {
    const now = new Date(2026, 10, 24, 15, 40).getTime();
    const HOUR = 3600e3;
    const status = {
      pid: 1234, since: now - 2 * HOUR, logs: 'C:\\Агентоград\\data\\keeper\\logs',
      programs: [
        { name: 'server', title: 'городок', state: 'running', pid: 2345, since: now - 2 * HOUR, starts: 1, exitCode: null, retryAt: null },
        { name: 'tunnel', title: 'Telegram', state: 'running', pid: 2346, since: now - 600e3, starts: 3, exitCode: 1, retryAt: null },
        { name: 'collector', title: 'сборщик', state: 'refused', pid: null, since: null, starts: 1, exitCode: 2, retryAt: null },
      ],
    };
    assert.deepEqual(statusLines(status, now), [
      'Агентоград работает в фоне с 13:40 (смотритель, процесс 1234).',
      '  городок   работает с 13:40 (процесс 2345)',
      '  Telegram  работает с 15:30 (процесс 2346), перезапусков: 2',
      '  сборщик   не настроена: программа не принимает свои настройки и не запускается',
      'Журналы: C:\\Агентоград\\data\\keeper\\logs',
    ]);
    const waiting = { name: 'server', title: 'городок', state: 'waiting', pid: null, since: null, starts: 4, exitCode: 1, retryAt: now + 120e3 };
    const outside = { ...waiting, exitCode: null, starts: 1 };
    const stopped = { ...waiting, state: 'stopped', retryAt: null };
    assert.deepEqual(statusLines({ ...status, programs: [waiting, outside, stopped] }, now).slice(1, 4), [
      '  городок  не работает (код 1), снова запущу в 15:42, перезапусков: 3',
      '  городок  не работает, снова запущу в 15:42',
      '  городок  остановлена',
    ]);
    // a code of Windows for a program that crashed, or was cut off, is written the way Windows writes it
    assert.equal(statusLines({ ...status, programs: [{ ...waiting, exitCode: 3221225477, starts: 1 }] }, now)[1], '  городок  не работает (код 0xC0000005), снова запущу в 15:42');
    assert.deepEqual([0, 1, 2, 255, 2147483647, 2147483648, 3221225477, 4294967295].map(codeWords), ['0', '1', '2', '255', '2147483647', '0x80000000', '0xC0000005', '0xFFFFFFFF']);
    // a keeper that has run since another day says which
    assert.equal(statusLines({ ...status, since: now - 30 * HOUR }, now)[0], 'Агентоград работает в фоне с 23.11, 09:40 (смотритель, процесс 1234).');
    assert.equal(when(now, now), '15:40');
    assert.equal(when(new Date(2026, 0, 5, 7, 5).getTime(), now), '05.01, 07:05');
  });
});

// ---------------------------------------------------------------------------------------------
// The keeper itself, started as a person starts it
// ---------------------------------------------------------------------------------------------

// ---------------------------------------------------------------------------------------------
// A program that goes on when whoever started it is gone
// ---------------------------------------------------------------------------------------------

/** The environment `env` on a computer where no program is found by its name alone: PowerShell among them. */
const withoutPrograms = (env: { USERPROFILE: string; HOME: string; CLAUDE_CONFIG_DIR: string; } | object) => ({ ...Object.fromEntries(Object.entries(env).filter(([name]) => name.toUpperCase() !== 'PATH')), PATH: folder('no-programs') });

/** Writes a file whole: whoever waits for it finds all of it or none of it. (As text of a program.) */
const WRITES_WHOLE = 'const writeWhole = (file, value) => { require("fs").writeFileSync(file + ".tmp", JSON.stringify(value)); require("fs").renameSync(file + ".tmp", file); };';

describe('keeper/background.ts: a program is started to go on when whoever started it is gone', () => {
  // (every kind of word a command line of Windows has a rule for)
  const WORDS = ['two words', 'Городок', 'ends with a backslash\\', 'a "quoted" word', 'back\\"slash', '', 'C:\\Program Files\\x\\', '%PATH%', 'a&b|c^d<e>f', "it's", 'tab\there'];

  /**
   * Starts a program that writes down what it was started with, in a folder whose name has a space
   * and letters of another alphabet, and waits for what it wrote.
   * @param on what becomes of the environment before it is handed over
   */
  async function tells(on: (env: object) => object = env => env) {
    const dir = path.join(folder('program'), 'Папка с пробелом');
    fs.mkdirSync(dir);
    const script = path.join(dir, 'tells.js');
    const told = path.join(dir, 'told.json');
    fs.writeFileSync(script, `${WRITES_WHOLE} writeWhole(process.env.TOLD, { pid: process.pid, words: process.argv.slice(2), folder: process.cwd(), env: process.env });`);
    const handed = on(environment(folder('home'), { TOLD: told, MARK: 'Томск & <co> %PATH% ^ "q"', EMPTY: '', lower_Case: '1' }));
    // (a variable that is named and has no value is one that is not there: as for any program Node starts)
    const made = startInBackground(process.execPath, [script, ...WORDS], { cwd: dir, env: { ...handed, NOT_THERE: undefined } });
    left.pids.add(made.pid!);
    await until(() => fs.existsSync(told), 'the program told what it was started with');
    return { made, dir, env: handed, seen: JSON.parse(fs.readFileSync(told, 'utf8')) };
  }

  test('it gets its words, its folder and its environment as they are, and belongs to nobody', async () => {
    const { made, dir, env, seen } = await tells();
    assert.deepEqual([made.own, made.why], [true, null]);
    assert.equal(seen.pid, made.pid, 'the process that is named is the program');
    assert.deepEqual(seen.words, WORDS);
    assert.equal(seen.folder, dir);
    // (Windows starts it with exactly what is handed over; elsewhere a system may add a thing of its own)
    if (windows) assert.deepEqual(seen.env, env);
    else for (const [name, value] of Object.entries(env)) assert.equal(seen.env[name], value, name);
  });

  test('where Windows will not start it, it is a child after all, with the same words: and that is said, with the reason', { skip: !windows && 'elsewhere a child that is started detached is its own already' }, async () => {
    const { made, dir, env, seen } = await tells(withoutPrograms);
    assert.equal(made.own, false);
    assert.match(made.why!, /^PowerShell не запустился: .*ENOENT/);
    assert.equal(seen.pid, made.pid);
    assert.deepEqual([seen.words, seen.folder], [WORDS, dir]);
    for (const [name, value] of Object.entries(env)) assert.equal(seen.env[name], value, name);
  });

  test('a program Windows cannot start: its refusal is said by its number, and nothing runs', { skip: !windows && 'elsewhere nobody is asked' }, async () => {
    const dir = folder('program');
    const made = startInBackground(path.join(dir, 'no-such-program.exe'), ['one'], { cwd: dir, env: environment(folder('home')) });
    assert.deepEqual([made.own, made.pid], [false, undefined]);
    assert.match(made.why!, /^Windows отказала, код [1-9]\d*$/);
    await pause(200); // (the child that was tried after it turns out not to exist either: no fault comes of that)
  });

  test('what an application has started ends with its job: a program started here is in nobody\'s job, and goes on', { skip: !windows && 'a job is a thing of Windows' }, async t => {
    const dir = folder('application');
    const env = environment(folder('home'));
    const stays = path.join(dir, 'stays.js');
    const report = path.join(dir, 'report.json');
    const application = path.join(dir, 'application.js');
    fs.writeFileSync(stays, 'setInterval(() => {}, 1000);');
    // the application starts two programs once it is told to (by then it is in the job): one as a
    // detached child, the way it used to be done, and one by keeper/background.ts
    fs.writeFileSync(application, `
      ${WRITES_WHOLE}
      const { spawn } = require('child_process');
      const { startInBackground } = require(${JSON.stringify(path.join(ROOT, 'keeper', 'background.ts'))});
      process.stdin.once('data', () => {
        const child = spawn(process.execPath, [${JSON.stringify(stays)}], { detached: true, stdio: 'ignore', windowsHide: true });
        child.unref();
        writeWhole(${JSON.stringify(report)}, { child: child.pid, own: startInBackground(process.execPath, [${JSON.stringify(stays)}], { cwd: ${JSON.stringify(dir)} }) });
      });
      setInterval(() => {}, 1000);
    `);
    const job = await makeJob(env);
    t.after(() => job.close());
    const program = spawn(process.execPath, [application], { env, cwd: dir, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
    left.programs.add(program);
    await job.take(program.pid!);
    program.stdin.write('go\n');
    await until(() => fs.existsSync(report), 'the application has started its two programs', 30000);
    const { child, own } = JSON.parse(fs.readFileSync(report, 'utf8'));
    for (const pid of [child, own.pid]) left.pids.add(pid);
    assert.deepEqual([own.own, own.why], [true, null]);
    assert.deepEqual([await job.has(program.pid!), await job.has(child), await job.has(own.pid)], [true, true, false], 'the application and its child are in the job; the program started of its own is not');

    await job.end();
    await until(() => !alive(program.pid!) && !alive(child), 'the application and its child ended with the job');
    await pause(300);
    assert.ok(alive(own.pid), 'the program of its own goes on');
  });
});

describe('keeper.ts: started in the background, asked, stopped', () => {
  /** the copy of the project the keeper of these tests is started from, and its keeper.ts */
  let project: string;
  let KEEPER: string;
  let env: { USERPROFILE: string; HOME: string; CLAUDE_CONFIG_DIR: string; };
  let home: string;
  let state: string;
  let port: Awaited<ReturnType<typeof freePort>>;

  before(async () => {
    // The copy is the program as it travels to another computer (keeper/pak.ts): its code and its
    // page, without the secrets and without what the programs have saved. That it is enough to run
    // on is what these tests show along the way.
    project = folder('project');
    unpack(pack(ROOT), project);
    assert.equal(fs.existsSync(path.join(project, '.env')), false, 'the copy has no secrets');
    KEEPER = path.join(project, 'keeper.ts');
    home = folder('home');
    state = path.join(folder('keeper'), 'state');
    port = await freePort();
    // (a clock in no place: the town asks no weather service anything; a home without a code: the
    // collector refuses to run; a computer without browsers: nothing the keeper does can open one)
    env = environment(home, { TZ: 'UTC', PORT: String(port), AGENTOGRAD_KEEPER_DIR: state, AGENTOGRAD_PROJECTS_DIR: folder('projects'), ...computer(folder).dirs });
    // before any of these tests has a keeper do anything: it is made sure, by looking only, that the
    // computer a keeper of the tests works on has no browser, and that its profile is not a real one
    assert.equal(browserSeenFrom(env), null, 'a browser is found on the computer of the tests');
    if (windows) assertNobodysProfileFrom(env);
  });

  /** Runs the keeper of the copy, and waits for it to end. */
  const keeperIn = (environmentOfIt: NodeJS.ProcessEnv) => (...args: string[]) => spawnSync(process.execPath, [KEEPER, ...args], { env: environmentOfIt, cwd: project, encoding: 'utf8', timeout: 60000, windowsHide: true });
  const keeper = (...args: string[]) => keeperIn(env)(...args);
  /** What the keeper of these tests answers to "status"; null when none runs. (Every process it names is ended when the file is done.) */
  async function statusNow() {
    const status = await ask(state, 'status').catch(() => null);
    if (status) for (const pid of [status.pid, ...status.programs.map(program => program.pid)]) if (pid) left.pids.add(pid);
    return status;
  }
  const answers = async () => {
    try {
      return (await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2000) })).status === 200;
    } catch (err) {
      return false;
    }
  };

  after(async () => {
    if (await statusNow()) keeper('stop');
    for (const pid of left.pids) end(pid);
  });

  test('what it is asked that it does not know is explained, and nothing is started', () => {
    for (const args of [['bogus'], ['start', 'relay'], ['autostart'], ['autostart', 'maybe'], ['autostart', 'on', 'bot'], ['shortcut'], ['shortcut', 'maybe'], ['pack', '--with-everything']]) {
      const run = keeper(...args);
      assert.equal(run.status, 2, `${args.join(' ')}: ${run.stderr}`);
      assert.match(run.stderr, /node keeper\.ts start/);
    }
    const help = keeper('help');
    assert.equal(help.status, 0);
    assert.match(help.stdout, /server, tunnel, collector/);
    assert.equal(keeper('status').stdout.split('\n')[0], 'В фоне ничего не работает. Запустить: node keeper.ts start');
    assert.equal(keeper('stop').stdout.trim(), 'В фоне ничего и не работало.');
  });

  test('autostart and the shortcuts, on and off: in the folders of the profile; "status" says whether the keeper starts with Windows', { skip: !windows && 'a shortcut is a thing of Windows' }, () => {
    const places = foldersOf(home);
    const link = (place: string) => path.join(places[place as keyof typeof places], 'Агентоград.lnk');
    const lastLine = (run: ReturnType<typeof keeper>) => run.stdout.trim().split('\n').pop();
    // The profile of these tests has none of its folders yet. That is said — and it is how this test
    // knows that the keeper it starts looks at this profile, and not at that of whoever runs the
    // tests: were the first line here (which only reads) to fail, nothing below would be tried.
    assert.equal(lastLine(keeper('status')), 'Включён ли автозапуск, узнать не удалось: у этого пользователя Windows нет папки автозагрузки.');
    const noStartup = keeper('autostart', 'on');
    assert.deepEqual([noStartup.status, noStartup.stdout, noStartup.stderr], [1, '', 'С автозапуском не получилось: у этого пользователя Windows нет папки автозагрузки.\n']);
    const noDesktop = keeper('shortcut', 'on');
    assert.deepEqual([noDesktop.status, noDesktop.stdout, noDesktop.stderr], [1, '', 'С ярлыками не получилось: у этого пользователя Windows нет папки рабочего стола.\n']);
    for (const dir of Object.values(places)) fs.mkdirSync(dir, { recursive: true });

    // ---- autostart
    assert.equal(lastLine(keeper('status')), 'Автозапуск при входе в Windows выключен (включить: node keeper.ts autostart on).');
    assert.equal(keeper('autostart', 'off').stdout.trim(), 'Автозапуск и не был включён.');
    const on = keeper('autostart', 'on', 'server');
    assert.equal(on.status, 0, on.stderr);
    assert.deepEqual(on.stdout.trim().split('\n'), [
      `Автозапуск включён: при входе в Windows Агентоград запустится в фоне. Ярлык: ${link('Startup')}`,
      'Сейчас в фоне ничего не работает. Запустить, не дожидаясь входа: node keeper.ts start',
    ]);
    // what the shortcut starts: this node, this keeper, in the folder of the project, with the program that was named
    assert.deepEqual(inProfile(home, () => autostart.read()), { link: link('Startup'), target: process.execPath, args: `"${KEEPER}" start server`, cwd: project, window: 7, icon: ',0' });
    assert.equal(lastLine(keeper('status')), 'Автозапуск при входе в Windows включён (выключить: node keeper.ts autostart off).');
    assert.deepEqual([fs.readdirSync(places.DesktopDirectory), fs.readdirSync(places.Programs)], [[], ['Startup']], 'the desktop and the Start menu are another matter');

    // ---- the shortcuts the town is opened by
    assert.equal(keeper('shortcut', 'off').stdout.trim(), 'Ярлыков и не было.');
    const made = keeper('shortcut', 'on');
    assert.equal(made.status, 0, made.stderr);
    assert.deepEqual(made.stdout.trim().split('\n'), [
      'Ярлыки «Агентоград» готовы: они открывают городок в собственном окне и сами запускают его, если он не запущен.',
      `  на рабочем столе: ${link('DesktopDirectory')}`,
      `  в меню «Пуск»: ${link('Programs')}`,
    ]);
    const emblem = path.join(state, 'agentograd.ico');
    assert.ok(fs.readFileSync(emblem).equals(icon.ico()), 'the emblem is kept with the keeper\'s own things');
    // what each starts: this node, this keeper with "open", in the folder of the project; and it bears the emblem
    assert.deepEqual(inProfile(home, () => desktop.read()), [['на рабочем столе', 'DesktopDirectory'], ['в меню «Пуск»', 'Programs']].map(([place, where]) => (
      { place, link: link(where), target: process.execPath, args: `"${KEEPER}" open`, cwd: project, window: 7, icon: `${emblem},0` })));
    assert.equal(keeper('shortcut', 'on').status, 0, 'switched on again: written anew');
    assert.deepEqual([fs.readdirSync(places.DesktopDirectory), fs.readdirSync(places.Programs).sort()], [['Агентоград.lnk'], ['Startup', 'Агентоград.lnk']]);

    const gone = keeper('shortcut', 'off');
    assert.deepEqual([gone.status, gone.stdout.trim().split('\n')], [0, [`Ярлык на рабочем столе убран: ${link('DesktopDirectory')}`, `Ярлык в меню «Пуск» убран: ${link('Programs')}`]]);
    assert.deepEqual([fs.readdirSync(places.DesktopDirectory), fs.readdirSync(places.Programs), fs.existsSync(emblem)], [[], ['Startup'], false]);
    assert.deepEqual(fs.readdirSync(places.Startup), ['Агентоград.lnk'], 'autostart is as it was');

    const off = keeper('autostart', 'off');
    assert.deepEqual([off.status, off.stdout.trim()], [0, `Автозапуск выключен: ярлык ${link('Startup')} удалён.`]);
    assert.deepEqual(fs.readdirSync(places.Startup), []);
    assert.equal(lastLine(keeper('status')), 'Автозапуск при входе в Windows выключен (включить: node keeper.ts autostart on).');
  });

  test('a pipe that is held and does not answer: that is said in a line, and no keeper is started beside it', async t => {
    const holder = holdPipe(state);
    t.after(() => holder.close());
    await holder.held;
    let asked = 0;
    holder.say = socket => {
      asked++;
      socket.end('busy\n');
    };
    // (not `keeper`: that one waits without letting this program answer on the pipe)
    const run = (...args: string[]) => new Promise<Ran>(resolve => {
      const child = spawn(process.execPath, [KEEPER, ...args], { env, cwd: project, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      left.programs.add(child);
      const printed = { stdout: '', stderr: '' };
      for (const name of ['stdout', 'stderr'] as const) child[name].setEncoding('utf8').on('data', chunk => { printed[name] += chunk; });
      child.once('close', status => resolve({ status, ...printed }));
    });
    for (const command of ['status', 'stop', 'start']) {
      const { status, stdout, stderr } = await run(command);
      assert.equal(stderr, 'Смотритель в фоне есть, но ответил не так, как отвечает смотритель. Попробуйте ещё раз чуть позже.\n', command);
      assert.deepEqual([status, stdout], [1, ''], command);
    }
    assert.equal(asked, 3, 'each asked once: "start" did not go on to start a keeper and ask that one');
  });

  test('start: the town runs without a window to keep open; the collector, which has no code here, is left alone', async () => {
    const started = keeper('start', 'server', 'collector');
    assert.equal(started.status, 0, started.stderr);
    const lines = started.stdout.trim().split('\n');
    assert.match(lines[0], /^Агентоград работает в фоне с \d\d:\d\d \(смотритель, процесс \d+\)\.$/);
    assert.match(lines[1], /^ {2}городок {2}работает с \d\d:\d\d \(процесс \d+\)$/);
    assert.match(lines[2], /^ {2}сборщик {2}/);
    assert.equal(lines[3], `Журналы: ${path.join(state, 'logs')}`);
    assert.equal(lines[4], 'Остановить: node keeper.ts stop');
    await until(answers, 'the town answers on its port');

    const status = (await statusNow())!;
    assert.ok(alive(status.pid) && status.pid !== process.pid, 'the keeper is a program of its own, and outlived the command that started it');
    await until(async () => (await statusNow())!.programs[1].state === 'refused', 'the collector refused its settings');
    assert.deepEqual((await statusNow())!.programs.map(program => [program.name, program.state, program.starts]), [['server', 'running', 1], ['collector', 'refused', 1]]);

    // what they printed is in their journals
    const journal = (name: string) => fs.readFileSync(path.join(state, 'logs', `${name}.log`), 'utf8');
    await until(() => journal('server').includes(`Агентоград: http://localhost:${port}`), 'the town said where it is');
    assert.match(journal('collector'), /Нужен личный код/);
    assert.match(journal('keeper'), /запускаю: городок, сборщик\.\n.*сборщик: программа не принимает свои настройки/s);
    for (const name of ['server', 'collector', 'keeper']) assert.match(journal(name), /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d /);
  });

  test('a second keeper of the same folder does not start: the first is shown instead', async () => {
    const again = keeper('start');
    assert.equal(again.status, 0);
    assert.match(again.stdout, /^Уже работает:\nАгентоград работает в фоне/);
    const here = keeper('run', 'server');
    assert.equal(here.status, 1);
    assert.match(here.stderr, /Смотритель уже работает/);
    assert.equal((await statusNow())!.programs.length, 2, 'and the first goes on as it was');
    assert.match(keeper('status').stdout, /городок {2}работает/);
  });

  test('a keeper that is ended the hard way takes its programs along: nothing is left running behind it', async () => {
    const { pid, programs } = (await statusNow())!;
    const town = programs[0].pid!;
    process.kill(pid);
    await until(() => !alive(pid) && !alive(town), 'the keeper and its town are gone');
    await until(async () => !(await answers()), 'nobody answers on the port of the town');
    assert.equal(await statusNow(), null);
  });

  test('stop: the programs are stopped, and then the keeper', async () => {
    assert.equal(keeper('start', 'server').status, 0);
    await until(answers, 'the town answers again');
    const { pid, programs } = (await statusNow())!;
    const stopped = keeper('stop');
    assert.equal(stopped.status, 0, stopped.stderr);
    assert.equal(stopped.stdout.trim(), 'Остановлено: в фоне больше ничего не работает.');
    await until(() => !alive(pid) && !alive(programs[0].pid!), 'both are gone');
    assert.equal(await answers(), false);
    assert.equal(await statusNow(), null);
    assert.match(fs.readFileSync(path.join(state, 'logs', 'keeper.log'), 'utf8'), /останавливаю программы: так велено\.\n$/);
  });

  test('restart: the programs that are named are started anew, with the settings they find now; a file of secrets that has appeared since is handed over', async () => {
    assert.equal(await statusNow(), null, 'nothing runs');
    const none = keeper('restart');
    assert.deepEqual([none.status, none.stdout.trim()], [1, 'В фоне ничего не работает. Запустить: node keeper.ts start']);
    assert.equal(keeper('restart', 'bot').status, 2, 'a name that is no program is said, with or without a keeper');

    // (the Telegram side of this copy has no token: it refuses, as the collector without a code does)
    assert.equal(keeper('start').status, 0);
    await until(async () => (await statusNow())!.programs.every(program => program.state !== 'running' || program.name === 'server'), 'the two without settings were refused');
    await until(answers, 'the town answers');
    const before = (await statusNow())!;
    assert.deepEqual(before.programs.map(program => [program.name, program.state, program.starts]), [['server', 'running', 1], ['tunnel', 'refused', 1], ['collector', 'refused', 1]]);

    // the town alone: stopped and started; the others are left as they are
    const town = keeper('restart', 'server');
    assert.equal(town.status, 0, town.stderr);
    assert.match(town.stdout, /^Запущено заново: городок\.\n {2}городок {3}работает с \d\d:\d\d \(процесс \d+\), перезапусков: 1\n {2}Telegram {2}не настроена/);
    await until(answers, 'the town answers again');
    const after = (await statusNow())!;
    assert.deepEqual(after.programs.map(program => [program.name, program.state, program.starts]), [['server', 'running', 2], ['tunnel', 'refused', 1], ['collector', 'refused', 1]]);
    assert.ok(after.pid === before.pid && after.programs[0].pid !== before.programs[0].pid && !alive(before.programs[0].pid!), 'the same keeper, another process of the town');
    assert.match(fs.readFileSync(path.join(state, 'logs', 'keeper.log'), 'utf8'), /запускаю заново: городок \(так велено\)\.\n$/);

    // A file of secrets appears. (Its token is one of the test's own, and beside it stands an address
    // no relay could have: so the Telegram side refuses before it asks anything of anybody.) Started
    // anew, the Telegram side is handed the file: what it refuses now is what the file says.
    const journal = () => fs.readFileSync(path.join(state, 'logs', 'tunnel.log'), 'utf8');
    assert.match(journal(), /Нужен токен бота/);
    assert.doesNotMatch(journal(), /PUBLIC_URL должен быть адресом/);
    fs.writeFileSync(path.join(project, '.env'), 'TELEGRAM_BOT_TOKEN=1:token-of-the-keeper-tests\nPUBLIC_URL=no address at all\n');
    try {
      const telegram = keeper('restart', 'tunnel');
      assert.equal(telegram.status, 0, telegram.stderr);
      assert.match(telegram.stdout, /^Запущено заново: Telegram\.\n/);
      await until(async () => (await statusNow())!.programs[1].state === 'refused' && (await statusNow())!.programs[1].starts === 2, 'it was started, and refused again');
      await until(() => /PUBLIC_URL должен быть адресом вида https:\/\/example\.com, получено: no address at all/.test(journal()), 'it read the file it was handed');
      assert.equal((await statusNow())!.programs[0].starts, 2, 'the town was not touched');
    } finally {
      fs.rmSync(path.join(project, '.env'));
    }

    // Asked over its pipe, as the town asks it: what is no list of names of programs starts nothing
    // anew (and is not taken for "all of them"); a name that is no program is said; no names at all: all that are kept.
    const startsNow = async () => (await statusNow())!.programs.map(program => program.starts);
    const startsBefore = await startsNow();
    for (const programs of [undefined, 'server', [42], ['server', null], { 0: 'server' }]) {
      assert.deepEqual(await ask(state, 'restart', 20000, { programs }), { error: 'не сказано, какие программы запустить заново' }, JSON.stringify(programs));
    }
    assert.match((await ask(state, 'restart', 20000, { programs: ['bot'] }))!.error!, /^Нет такой программы: bot\./);
    assert.deepEqual(await startsNow(), startsBefore, 'none of these started anything anew');
    const all = (await ask(state, 'restart', 30000, { programs: [] }))!;
    assert.deepEqual(all.restarted, ['server', 'tunnel', 'collector']);
    assert.deepEqual(all.programs!.map(program => program.starts), startsBefore.map(starts => starts + 1));
    await until(answers, 'the town answers again');

    // a keeper that was told to keep the town alone has no Telegram side to start anew
    assert.equal(keeper('stop').status, 0);
    await until(async () => !(await answers()) && (await statusNow()) === null, 'everything is stopped');
    assert.equal(keeper('start', 'server').status, 0);
    const notKept = keeper('restart', 'tunnel', 'collector');
    assert.deepEqual([notKept.status, notKept.stdout.trim().split('\n')[0]], [1, 'Смотритель в фоне запущен без этих программ: перезапускать нечего.']);
    assert.doesNotMatch(fs.readFileSync(path.join(state, 'logs', 'keeper.log'), 'utf8').split('запускаю: городок.').pop()!, /запускаю заново/, 'and its journal says nothing of a restart that was not made');
    assert.equal((await statusNow())!.programs.length, 1);
    assert.equal(keeper('stop').status, 0);
    await until(async () => !(await answers()) && (await statusNow()) === null, 'everything is stopped');
  });

  test('a keeper that an application started outlives it: when Windows ends all that the application has started, the keeper and its town go on', { skip: !windows && 'a job is a thing of Windows' }, async t => {
    assert.equal(await statusNow(), null, 'nothing runs');
    const dir = folder('application');
    const report = path.join(dir, 'report.json');
    const application = path.join(dir, 'application.js');
    // (the application starts the keeper once it is told to: by then it is in the job)
    fs.writeFileSync(application, `
      ${WRITES_WHOLE}
      process.stdin.once('data', () => {
        const started = require('child_process').spawnSync(process.execPath, [${JSON.stringify(KEEPER)}, 'start', 'server'], { encoding: 'utf8', windowsHide: true });
        writeWhole(${JSON.stringify(report)}, { status: started.status, stdout: started.stdout, stderr: started.stderr });
      });
      setInterval(() => {}, 1000);
    `);
    const job = await makeJob(env);
    t.after(() => job.close());
    const program = spawn(process.execPath, [application], { env, cwd: project, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
    left.programs.add(program);
    await job.take(program.pid!);
    program.stdin.write('go\n');
    await until(() => fs.existsSync(report), 'the application has started the keeper', 30000);
    const started = JSON.parse(fs.readFileSync(report, 'utf8'));
    assert.equal(started.status, 0, started.stderr);
    assert.equal(started.stdout.trim().split('\n').pop(), 'Остановить: node keeper.ts stop', 'nothing is said of a keeper that would end with the application');
    await until(answers, 'the town answers');
    const before = (await statusNow())!;
    assert.deepEqual([await job.has(program.pid!), await job.has(before.pid), await job.has(before.programs[0].pid!)], [true, false, false], 'the application is in the job; the keeper and its town are not');

    await job.end();
    await until(() => !alive(program.pid!), 'the application ended with its job');
    await pause(500);
    const now = await statusNow();
    assert.ok(now && (await answers()), 'the keeper answers, and so does its town');
    assert.deepEqual([now.pid, now.programs[0].pid, now.programs[0].starts], [before.pid, before.programs[0].pid, 1], 'the same keeper, the same town, never started again');
    assert.equal(keeper('stop').status, 0);
    await until(async () => !(await answers()) && (await statusNow()) === null, 'everything is stopped');
  });

  test('where Windows will not start the keeper of its own, it runs all the same: and the person is told what that means, and why', { skip: !windows && 'elsewhere a child that is started detached is its own already' }, async () => {
    const started = keeperIn(withoutPrograms(env))('start', 'server');
    assert.equal(started.status, 0, started.stderr);
    const lines = started.stdout.trim().split('\n');
    assert.match(lines[0], /^Агентоград работает в фоне с \d\d:\d\d \(смотритель, процесс \d+\)\.$/);
    assert.match(lines.at(-1)!, /^Запустить смотрителя отдельно от этого окна не вышло \(PowerShell не запустился: .*ENOENT\): если программа, из которой он запущен, завершит свои процессы, он завершится вместе с ними\.$/);
    await until(answers, 'the town answers');
    assert.ok(await statusNow());
    assert.equal(keeper('stop').status, 0);
    await until(async () => !(await answers()) && (await statusNow()) === null, 'everything is stopped');
  });

  test('open: the town in a window of its own; it is started first when it does not answer, and never twice', { skip: !windows && 'a window of its own is arranged for Windows' }, async () => {
    /**
     * The keeper on a computer whose browsers are the files put there (none, to begin with). Before it
     * is told to open anything it is made sure, by looking only, that the browser it would find there
     * is the one the test has put there: not one of whoever runs the tests.
     */
    function keeperOn(browsers: Record<string, string | undefined> = {}) {
      const { dirs, put } = computer(folder);
      const there = Object.entries(browsers).map(([name, content]) => ({ name, exe: put(name, { content }) }));
      const environmentOfIt = { ...env, ...dirs };
      assert.deepEqual(browserSeenFrom(environmentOfIt), there[0] || null);
      return { open: () => keeperIn(environmentOfIt)('open') };
    }
    const address = `http://localhost:${port}`;
    assert.equal(await statusNow(), null, 'nothing runs');

    // no browser that could do it: the town is started all the same, and the person is told where it is
    const told = keeperOn().open();
    assert.equal(told.status, 1, told.stderr);
    assert.equal(told.stderr, `Городок работает: ${address}\nОткройте этот адрес в браузере сами: программы, которая показала бы его отдельным окном (Edge, Chrome), здесь не нашлось.\n`);
    assert.match(told.stdout, /^Агентоград работает в фоне с \d\d:\d\d \(смотритель, процесс \d+\)\.\n/, 'it said what it started');
    assert.equal(await answers(), true);
    const first = (await statusNow())!;
    // everything the keeper keeps was started; in this copy of the project the Telegram side has no token and the collector no code
    await until(async () => (await statusNow())!.programs.every(program => program.state !== 'running' || program.name === 'server'), 'the two without settings were refused');
    assert.deepEqual((await statusNow())!.programs.map(program => [program.name, program.state]), [['server', 'running'], ['tunnel', 'refused'], ['collector', 'refused']]);

    // a browser is there: the window is opened by it; the town, which answers, is not started again
    // (a program of Windows that does nothing with what it is told stands in for the browser)
    const shown = keeperOn({ Edge: undefined }).open();
    assert.deepEqual([shown.status, shown.stdout, shown.stderr], [0, 'Городок открыт в своём окне (Edge).\n', '']);
    const now = (await statusNow())!;
    assert.deepEqual([now.pid, now.programs[0].pid, now.programs[0].starts], [first.pid, first.programs[0].pid, 1], 'the same keeper, the same town');

    // a browser that cannot be started: said, with its name and the address
    const failed = keeperOn({ Chrome: 'this is no program\n' }).open();
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, new RegExp(`^Городок работает, но открыть его окно не удалось \\(Chrome: .+\\)\\. Его адрес: ${address}\\n$`));
    assert.equal(failed.stdout, '');

    assert.equal(keeper('stop').status, 0);
    await until(async () => !(await answers()) && (await statusNow()) === null, 'everything is stopped');
  });

  test('open, when the town is not coming: that is said at once, with the reason, instead of being waited for', { skip: !windows && 'a window of its own is arranged for Windows' }, async () => {
    const address = `http://localhost:${port}`;
    /** `keeper open` on a computer that has a browser, without holding this program up meanwhile. */
    const open = () => new Promise<Ran>(resolve => {
      const { dirs, put } = computer(folder);
      put('Edge');
      const child = spawn(process.execPath, [KEEPER, 'open'], { env: { ...env, ...dirs }, cwd: project, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      left.programs.add(child);
      const printed = { stdout: '', stderr: '' };
      for (const name of ['stdout', 'stderr'] as const) child[name].setEncoding('utf8').on('data', chunk => { printed[name] += chunk; });
      child.once('close', status => resolve({ status, ...printed }));
    });

    // the keeper runs, but was told to keep something other than the town
    assert.equal(keeper('start', 'collector').status, 0);
    const began = Date.now();
    const without = await open();
    assert.equal(without.status, 1);
    assert.equal(without.stderr, 'Смотритель в фоне запущен без городка, поэтому открыть нечего. Остановите его (node keeper.ts stop) и откройте городок снова: тогда запустится всё.\n');
    assert.doesNotMatch(without.stdout, /Городок открыт/);
    assert.equal(keeper('stop').status, 0);
    await until(async () => (await statusNow()) === null, 'that keeper is stopped');

    // something else holds the port of the town, and answers there: it is not taken for the town, and nothing of it is shown
    const other = http.createServer((request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end('{"service":"of somebody else"}');
    });
    await new Promise<void>(resolve => other.listen(port, '127.0.0.1', resolve));
    try {
      const taken = await open();
      assert.equal(taken.status, 1);
      assert.match(taken.stderr, new RegExp(`^Городок не запускается \\(код 1\\): возможно, его порт ${port} занят другой программой\\. Что он написал: .+server\\.log\\n$`));
      assert.doesNotMatch(taken.stdout, /Городок открыт/, 'no window on somebody else\'s page');
      assert.match(fs.readFileSync(path.join(state, 'logs', 'server.log'), 'utf8'), new RegExp(`Порт ${port} уже занят`), 'and the journal it names says why');
    } finally {
      await new Promise(resolve => other.close(resolve));
      keeper('stop');
    }
    await until(async () => (await statusNow()) === null, 'nothing is left running');
    assert.ok(Date.now() - began < 15000, `neither was waited for as long as a town gets to answer: ${Date.now() - began} ms`);
    assert.equal(address, `http://localhost:${port}`);
  });

  test('install and uninstall: all of it at once, and none of it; not beside another copy of the program that is at work already', { skip: !windows && 'set up for Windows' }, async () => {
    const places = foldersOf(home);
    for (const dir of Object.values(places)) fs.mkdirSync(dir, { recursive: true });
    const links = () => Object.values(places).map(dir => fs.readdirSync(dir).filter(name => name.endsWith('.lnk')));
    assert.deepEqual(links(), [[], [], []], 'nothing is set up yet');

    // another copy of the program runs its town on this computer (here: the town alone, started by hand)
    const other = start(['server.ts'], env);
    try {
      assert.ok(await other.saw(/Агентоград: http/), other.printed());
      const refused = keeper('install');
      assert.equal(refused.status, 1);
      assert.equal(refused.stderr, `На этом компьютере уже работает Агентоград из другой папки: городок отвечает по адресу http://localhost:${port}, а запущен он не отсюда. Сначала остановите его (в его папке: node keeper.ts stop), потом повторите.\n`);
      assert.deepEqual([refused.stdout, links(), await statusNow()], ['', [[], [], []], null], 'and nothing was set up or started');
    } finally {
      await other.end();
    }
    await until(async () => !(await answers()), 'the other town is gone');

    const installed = keeper('install');
    assert.equal(installed.status, 0, installed.stderr);
    assert.deepEqual(links(), [['Агентоград.lnk'], ['Агентоград.lnk'], ['Агентоград.lnk']], 'at logon, on the desktop, in the Start menu');
    assert.match(installed.stdout, /Ярлыки «Агентоград» готовы[\s\S]*Автозапуск включён[\s\S]*Агентоград работает в фоне/);
    // (this computer has no browser to show the town in a window of its own: the person is told its address, and the rest is done)
    assert.match(installed.stderr, new RegExp(`^Городок работает: http://localhost:${port}\\n`));
    const running = await statusNow();
    assert.ok(running && (await answers()), 'the keeper runs, and its town answers');

    // set up again while it runs: the same keeper, the same shortcuts
    assert.equal(keeper('install').status, 0);
    assert.equal((await statusNow())!.pid, running.pid);

    const removed = keeper('uninstall');
    assert.deepEqual([removed.status, removed.stderr], [0, '']);
    assert.match(removed.stdout, new RegExp(`^Остановлено: в фоне больше ничего не работает\\.\\n[\\s\\S]*Агентоград убран с этого компьютера\\. Его папку можно удалить: ${project.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}\\n$`));
    assert.deepEqual(links(), [[], [], []]);
    await until(async () => !(await answers()) && (await statusNow()) === null, 'nothing runs');
    assert.equal(keeper('uninstall').status, 0, 'taken off twice: no harm');
  });
});
