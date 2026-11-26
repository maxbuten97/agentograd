'use strict';

/**
 * Keeps programs running: starts each, hands on what it prints, starts it again when it ends without
 * having been told to (it stopped by itself, or was ended from outside), and stops them all in good
 * order when told to.
 *
 *   - A program that ends with code 2 has refused its settings (that is what the programs of the
 *     project mean by 2: no token, no code, a parameter they do not know). Starting it again would
 *     change nothing, so it is left alone.
 *   - Any other end is a failure that may pass (a port that is taken, a network that is down): the
 *     program is started again after a pause. The pause doubles while the program keeps stopping
 *     soon after it starts, and is short again once it has stayed up for a while.
 */

const { spawn } = require('child_process');
const readline = require('readline');
const { STOP } = require('../server/lifeline');
const { codeWords } = require('./report');
const { leftOut } = require('./programs');

const PACE = {
  /** the pause before a program that stopped is started again; doubled after every early stop, up to… */
  retryMs: 5000,
  retryMaxMs: 5 * 60e3,
  /** a program that ran this long did not stop "soon after it started" */
  steadyMs: 60e3,
  /** how long a program gets to stop when asked, before it is ended the hard way */
  stopMs: 5000,
};

/** The exit code by which a program of the project says that it will not run with its settings. */
const REFUSED = 2;

/**
 * How a program stands, as the supervisor tells it to whoever asks (`status`): what each thing means
 * is said in the constructor, where the programs are listed.
 * @typedef {object} Standing
 * @property {string} name
 * @property {string} title
 * @property {string} state 'running' | 'waiting' | 'refused' | 'stopped'
 * @property {number|null} pid its process, while it runs
 * @property {number|null} since when it was started last, while it runs
 * @property {number} starts
 * @property {number|null} exitCode
 * @property {number|null} retryAt
 */

class Supervisor {
  /**
   * @param {object} options
   * @param {Array<{name: string, title: string, command: string, args: string[], without?: string[]}>} options.programs
   *        `without`: the variables of the environment a program is not handed (keeper/programs.js)
   * @param {string} options.cwd the folder they are started in
   * @param {Record<string, string|undefined>} [options.env] their environment
   * @param {(name: string, line: string) => void} options.heard a line a program has printed
   * @param {(text: string) => void} options.say what the supervisor itself has to tell
   * @param {Partial<typeof PACE>} [options.pace] other waits than the usual ones
   */
  constructor({ programs, cwd, env = process.env, heard, say, pace }) {
    this.cwd = cwd;
    this.env = env;
    this.heard = heard;
    this.say = say;
    this.pace = { ...PACE, ...pace };
    this.stopping = false;
    /**
     * A program and how it stands:
     *   state    'running' | 'waiting' (it ended without being told to, and will be started again) | 'refused' | 'stopped'
     *   child    its process while it runs
     *   since    when it was started last
     *   starts   how many times it has been started
     *   exitCode how it ended last (null: it has not ended yet, was ended by a signal, or could not be started)
     *   retryAt  when it will be started again, while it waits
     *   pause    the pause before its next start, should it stop soon
     *   halting  it has been told to end, and has not ended yet
     *   waiters  who is to be told when it has ended
     */
    this.entries = programs.map(spec => ({ spec, state: 'stopped', child: null, since: null, starts: 0, exitCode: null, retryAt: null, pause: this.pace.retryMs, timer: null, halting: false, waiters: [] }));
    /**
     * the restarts that were asked for, one after another: two of them never start the same program twice
     * @type {Promise<unknown>}
     */
    this.restarts = Promise.resolve();
  }

  /** Starts every program. */
  start() {
    for (const entry of this.entries) this.run(entry);
  }

  run(entry) {
    const { spec } = entry;
    Object.assign(entry, { child: null, state: 'running', since: Date.now(), starts: entry.starts + 1, retryAt: null, timer: null });
    // A program that could not be started at all has ended as much as one that started and stopped.
    // Node tells of it in two ways, at once or a moment later, depending on what stood in the way.
    const notStarted = (child, err) => this.ended(entry, child, null, `не запустилась (${err.message})`);
    let child;
    try {
      // (no window of its own: the keeper may run where there is no console to share)
      child = spawn(spec.command, spec.args, { cwd: this.cwd, env: leftOut(this.env, spec.without || []), stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
    } catch (err) {
      notStarted(null, err);
      return;
    }
    entry.child = child;
    for (const stream of [child.stdout, child.stderr]) {
      readline.createInterface({ input: stream }).on('line', line => this.heard(spec.name, line));
    }
    child.once('error', err => notStarted(child, err));
    // A program that was ended by a signal has no code. (Windows has no signals: a program that is
    // ended there from outside, in the Task Manager, ends with a code like one that stopped by itself.)
    child.once('exit', (code, signal) => this.ended(entry, child, code, `перестала работать (${code === null ? `сигнал ${signal}` : `код ${codeWords(code)}`})`));
  }

  /**
   * A program has ended, or could not be started.
   * @param {number|null} code its exit code, when it has one
   * @param {string} how what became of it, in words for the journal
   */
  ended(entry, child, code, how) {
    if (entry.child !== child) return;
    entry.child = null;
    entry.exitCode = code;
    const { title } = entry.spec;
    // (it was told to end: by the stopping of them all, or to be started anew)
    const told = this.stopping || entry.halting;
    entry.halting = false;
    for (const done of entry.waiters.splice(0)) done();
    if (told) {
      entry.state = 'stopped';
      return;
    }
    if (code === REFUSED) {
      entry.state = 'refused';
      this.say(`${title}: программа не принимает свои настройки (код 2), перезапускать её бесполезно. Что не так, она написала в своём журнале.`);
      return;
    }
    // it had stayed up: whatever stopped it now is a new trouble, and the pauses begin anew
    if (Date.now() - entry.since >= this.pace.steadyMs) entry.pause = this.pace.retryMs;
    const pause = entry.pause;
    entry.pause = Math.min(pause * 2, this.pace.retryMaxMs);
    entry.state = 'waiting';
    entry.retryAt = Date.now() + pause;
    this.say(`${title}: ${how}. Запущу снова через ${Math.round(pause / 1000)} с.`);
    entry.timer = setTimeout(() => this.run(entry), pause);
  }

  /** @returns {Standing[]} how every program stands, in the order they were given */
  status() {
    return this.entries.map(entry => ({
      name: entry.spec.name,
      title: entry.spec.title,
      state: entry.state,
      pid: entry.child ? entry.child.pid : null,
      since: entry.state === 'running' ? entry.since : null,
      starts: entry.starts,
      exitCode: entry.exitCode,
      retryAt: entry.retryAt,
    }));
  }

  /**
   * Ends one program, if it runs: it is asked to (it saves what it has to and ends), and when it has
   * not ended in time it is ended the hard way. One that only waited to be started again no longer does.
   * @returns {Promise<void>} when it has ended
   */
  halt(entry) {
    clearTimeout(entry.timer);
    entry.timer = null;
    entry.retryAt = null;
    const child = entry.child;
    if (!child) {
      if (entry.state === 'waiting') entry.state = 'stopped';
      return Promise.resolve();
    }
    return new Promise(resolve => {
      // (however it ends: by itself, the hard way, or by turning out never to have started)
      entry.waiters.push(resolve);
      // one that has been told already is told once, and given its time once
      if (entry.halting) return;
      entry.halting = true;
      const hard = setTimeout(() => child.kill(), this.pace.stopMs);
      entry.waiters.push(() => clearTimeout(hard));
      // A message, not a signal: on Windows a signal ends a process before it can save anything.
      // One that cannot be told (it has no channel, or the channel is closing) is ended the hard way.
      if (child.connected) {
        child.send(STOP, err => {
          if (err) child.kill();
        });
      } else {
        child.kill();
      }
    });
  }

  /**
   * Stops every program in good order. Nothing is started again afterwards.
   * @returns {Promise<void>} when all of them have ended
   */
  stop() {
    this.stopping = true;
    return Promise.all(this.entries.map(entry => this.halt(entry))).then(() => {});
  }

  /**
   * Starts programs anew, each as it is described now: its settings have changed, and with them,
   * maybe, what it is started with. One that runs is stopped in good order first; one that had
   * refused its settings, or waited to be started again, is simply started.
   * @param {Array<{name: string, title: string, command: string, args: string[]}>} specs the programs as they
   *        are to be started from now on; those this supervisor does not keep are left out
   * @returns {Promise<string[]>} the names of those that were started anew, once they have been
   */
  restart(specs) {
    const done = this.restarts.then(async () => {
      const mine = specs.map(spec => ({ spec, entry: this.entries.find(entry => entry.spec.name === spec.name) })).filter(({ entry }) => entry);
      await Promise.all(mine.map(async ({ spec, entry }) => {
        await this.halt(entry);
        if (this.stopping) return;
        entry.spec = spec;
        // (what stopped it before is not what will stop it now: its pauses begin anew)
        entry.pause = this.pace.retryMs;
        this.run(entry);
      }));
      return mine.map(({ spec }) => spec.name);
    });
    this.restarts = done.catch(() => {});
    return done;
  }
}

module.exports = { Supervisor, REFUSED };
