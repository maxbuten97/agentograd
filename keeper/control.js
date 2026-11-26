'use strict';

/**
 * How a keeper that runs in the background is spoken to: over a local pipe that it alone holds.
 * (A program without a window cannot be stopped with Ctrl+C, and on Windows it cannot be sent a
 * signal either.) Holding the pipe is also what makes it the only keeper of its folder: a second
 * one finds the pipe taken.
 *
 * A question is one line of JSON, { "ask": "status" | "stop" | "restart", ... }, and so is the answer.
 * (What else a question says, such as which programs to start anew, stands beside "ask".)
 *
 * Which keeper: the one whose state is kept in the folder that is named. A copy of the program has
 * one such folder (`stateDir`), and by it the programs of the copy find their own keeper.
 */

const net = require('net');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/** @import { Standing } from './supervisor' */

/**
 * What a keeper answers, by what it is asked (the answers are made in keeper.js, `run`):
 *   status    how it stands: its process, since when it runs, the folder of its journals, why they
 *             are not being written (when they are not), and how each of its programs stands;
 *   stop      that it has stopped them: it ends as soon as it has said so;
 *   restart   the names of the programs it started anew, and how all of them stand now; or `error`:
 *             why it started none.
 * @typedef {object} Answers
 * @property {{pid: number, since: number, logs: string, journalError: string|null, programs: Standing[]}} status
 * @property {{stopped: true}} stop
 * @property {{restarted?: string[], programs?: Standing[], error?: string}} restart
 */

/**
 * An answer of a keeper: to one of the questions above; or, to what it could not answer (a question it
 * does not know, an answer that broke off in the making), why not.
 * @typedef {Answers[keyof Answers] | {error: string}} Answer
 */

/** A question longer than this is no question of ours. */
const QUESTION_MAX = 1024;

/**
 * Where the keeper of this copy of the program keeps its journals, and by which its pipe is named:
 * data/keeper in the folder of the program, unless the environment names another folder (another
 * folder: another keeper).
 */
const stateDir = () => path.resolve(process.env.AGENTOGRAD_KEEPER_DIR || path.join(__dirname, '..', 'data', 'keeper'));

/** Somebody holds the pipe of a keeper and does not answer as a keeper does: not in time, not in words, or not to the end. */
class NoAnswer extends Error {}

/**
 * A folder by the one name the system itself has for it, however it was written: from where this
 * program stands, through a link, or by the short name Windows keeps beside the long one (and gives
 * out as the name of the temporary folder of a person whose name is not in Latin letters).
 * A folder that is not there has no such name yet: it keeps the one it was written by.
 */
function oneName(dir) {
  const whole = path.resolve(dir);
  try {
    return fs.realpathSync.native(whole);
  } catch (err) {
    return whole; // (not there: nobody keeps anything in it, and no keeper holds its pipe)
  }
}

/** The pipe of the keeper whose state is kept in the folder `dir`: one folder, one pipe. */
function pipeOf(dir) {
  const whole = oneName(dir);
  if (process.platform !== 'win32') return path.join(whole, 'keeper.sock');
  // (Windows keeps pipes in a namespace of their own, and takes names in either case for one)
  return `\\\\.\\pipe\\agentograd-keeper-${crypto.createHash('sha256').update(whole.toLowerCase()).digest('hex').slice(0, 16)}`;
}

/**
 * Asks the keeper of `dir` a question.
 * @template {keyof Answers} Q
 * @param {string} dir
 * @param {Q} question 'status', 'stop' or 'restart'
 * @param {number} [timeoutMs] how long the answer is waited for
 * @param {Record<string, unknown>} [more] what else the question says ({ programs: ['tunnel'] })
 * @returns {Promise<Answers[Q]|null>} its answer, taken as it is written (whoever holds the pipe of a folder
 *          is the keeper of that copy of the program); null when no keeper runs there. Rejects with
 *          NoAnswer when the pipe is held and no answer comes of it.
 */
function ask(dir, question, timeoutMs = 20000, more = {}) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(pipeOf(dir));
    let text = '';
    socket.setEncoding('utf8');
    socket.setTimeout(timeoutMs, () => socket.destroy(new NoAnswer('не ответил вовремя')));
    socket.once('connect', () => socket.write(`${JSON.stringify({ ...more, ask: question })}\n`));
    socket.on('data', chunk => {
      text += chunk;
    });
    socket.once('error', /** @param {NodeJS.ErrnoException} err */ err => {
      // nobody holds the pipe (or, elsewhere than on Windows, the file of a keeper that is gone is left behind)
      if (err.code === 'ENOENT' || err.code === 'ECONNREFUSED') resolve(null);
      else reject(err instanceof NoAnswer ? err : new NoAnswer(`связь с ним оборвалась (${err.code || err.message})`));
    });
    socket.once('end', () => {
      try {
        resolve(JSON.parse(text));
      } catch (err) {
        reject(new NoAnswer('ответил не так, как отвечает смотритель'));
      }
    });
  });
}

/**
 * Takes the pipe of `dir` and answers what is asked over it.
 * @param {string} dir
 * @param {(question: string, said: Record<string, unknown>) => Answer|Promise<Answer>} answer `said`: the whole
 *        of what was asked, as it was parsed: whatever came over the pipe, to be looked at before it is used
 * @param {(question: string) => void} [answered] called once an answer has been handed over to whoever asked
 * @returns {Promise<import('net').Server>} rejects with an error of code EADDRINUSE when a keeper holds the pipe already
 */
async function listen(dir, answer, answered = () => {}) {
  const pipe = pipeOf(dir);
  // Elsewhere than on Windows the pipe is a file, and a keeper that was ended the hard way leaves
  // it behind: a file nobody listens at is removed. (One that is held stays, answered at or not.)
  if (process.platform !== 'win32' && fs.existsSync(pipe)) {
    const held = await ask(dir, 'status', 2000).then(reply => reply !== null, () => true);
    if (!held) fs.rmSync(pipe, { force: true });
  }

  const server = net.createServer(socket => {
    let text = '';
    let heard = false;
    socket.setEncoding('utf8');
    socket.on('error', () => {}); // (whoever asked has gone: there is nobody to tell)
    socket.on('data', chunk => {
      if (heard) return;
      text += chunk;
      const end = text.indexOf('\n');
      if (end < 0) {
        if (text.length > QUESTION_MAX) socket.destroy();
        return;
      }
      heard = true;
      let said = null;
      try {
        said = JSON.parse(text.slice(0, end));
      } catch (err) {
        // (what is no JSON asks nothing)
      }
      if (!said || typeof said !== 'object' || Array.isArray(said)) said = {};
      const question = typeof said.ask === 'string' ? said.ask : '';
      Promise.resolve()
        .then(() => answer(question, said))
        .catch(err => ({ error: String(err && err.message ? err.message : err) }))
        .then(reply => socket.end(`${JSON.stringify(reply)}\n`, () => answered(question)));
    });
  });
  await new Promise(/** @param {(value: void) => void} resolve */ (resolve, reject) => {
    server.once('error', reject);
    server.listen(pipe, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  return server;
}

module.exports = { stateDir, pipeOf, ask, listen, NoAnswer };
