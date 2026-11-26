#!/usr/bin/env node
'use strict';

/**
 * Агентоград — the Telegram Mini App from this computer, without a server of your own:
 *
 *   node --env-file=.env tunnel.js          (or: npm run tunnel)
 *
 * Opens a temporary public https address through localhost.run (an ssh reverse tunnel: nothing to
 * install, no account) and runs the relay under it. The free address changes from time to time;
 * every time it does, the relay is restarted under the new one, so the bot's «Городок» button
 * keeps working.
 *
 * Everything the relay sends and receives then passes through the servers of localhost.run, and
 * this computer has to stay on. For anything lasting use a server of your own: see TELEGRAM.md.
 *
 * To have it run in the background, and start with Windows, leave it to the keeper (keeper.js).
 */

const { spawn } = require('child_process');
const path = require('path');
const readline = require('readline');
const { readConfig, ConfigError } = require('./relay/config');
const { addressIn, sshArguments } = require('./relay/tunnel');
const { logTime } = require('./relay/log');
const { endWithStarter, STOP } = require('./server/lifeline');

/** Pause before a tunnel that closed, or a relay that stopped by itself, is started again. */
const RETRY_MS = 5000;
/** How long the relay gets to save and stop before it is ended the hard way. */
const STOP_MS = 4000;
/** A tunnel that has not named its address after this long gets its output shown: something is off. */
const SILENT_MS = 30000;
/** How many lines of a tunnel's output are kept to explain a failure. */
const HEARD_MAX = 40;

const say = text => console.log(`[туннель] ${logTime()} ${text}`);

/** Exit code of the leash when there is no ssh program on this computer. */
const NO_SSH = 127;

/**
 * `node tunnel.js --leash <ssh arguments…>`: runs ssh and ends it when the program that started
 * this one is gone. Windows does not end the children of a process that is closed the hard way;
 * without the leash the tunnel would stay open behind a tunnel.js that no longer exists.
 */
function leash(sshArgs) {
  // stdin is a pipe that is never closed: ssh gets no end of input for as long as the leash lives
  const ssh = spawn('ssh', sshArgs, { stdio: ['pipe', 'inherit', 'inherit'], windowsHide: true });
  ssh.on('error', /** @param {NodeJS.ErrnoException} err */ err => {
    if (err.code !== 'ENOENT') console.error(`Не удалось запустить ssh: ${err.message}`);
    process.exit(err.code === 'ENOENT' ? NO_SSH : 1);
  });
  ssh.on('exit', code => process.exit(code === null ? 1 : code));
  const letGo = () => ssh.kill();
  process.on('disconnect', letGo);
  process.on('SIGINT', letGo);
  process.on('SIGTERM', letGo);
}

function main() {
  let config;
  try {
    // the relay checks its settings itself; here they are read to fail before anything is opened
    config = readConfig([], process.env);
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    console.error(err.message);
    process.exit(2);
  }

  let ssh = null;
  let relay = null;
  /** the address the tunnel has now, and the one the running relay was started under */
  let tunnelAddress = null;
  let relayAddress = null;
  let settling = false;
  let stopping = false;

  function startRelay(url) {
    relayAddress = url;
    /**
     * (the process of the relay; and, noted on it, that it was asked to stop: see stopRelay)
     * @type {import('child_process').ChildProcess & {askedToStop?: boolean}}
     */
    const child = spawn(process.execPath, [path.join(__dirname, 'relay.js')], {
      env: { ...process.env, PUBLIC_URL: url },
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      // (no window of its own: this program may run where there is no console to share)
      windowsHide: true,
    });
    relay = child;
    child.on('exit', code => {
      if (relay === child) relay = null;
      if (stopping || child.askedToStop) return;
      // the relay refuses its settings: starting it again would not help
      if (code === 2) {
        stop(2);
        return;
      }
      say(`ретранслятор остановился сам (код ${code}). Запускаю заново через ${RETRY_MS / 1000} с.`);
      setTimeout(settle, RETRY_MS);
    });
  }

  /**
   * Asks the relay to save and stop, and waits until it has.
   * @returns {Promise<void>}
   */
  function stopRelay() {
    const child = relay;
    if (!child) return Promise.resolve();
    child.askedToStop = true;
    return new Promise(resolve => {
      const hard = setTimeout(() => child.kill(), STOP_MS);
      child.once('exit', () => {
        clearTimeout(hard);
        resolve();
      });
      // a message, not a signal: on Windows a signal ends a process before it can save anything
      if (child.connected) child.send(STOP);
      else child.kill();
    });
  }

  /**
   * Brings the relay in line with the tunnel: running, and under the tunnel's present address.
   * One at a time: an address that changes while the relay is being restarted is picked up by the same loop.
   */
  async function settle() {
    if (settling) return;
    settling = true;
    try {
      while (!stopping && tunnelAddress && (relayAddress !== tunnelAddress || !relay)) {
        await stopRelay();
        if (!stopping) startRelay(tunnelAddress);
      }
    } finally {
      settling = false;
    }
  }

  function openTunnel() {
    const sshArgs = sshArguments({ port: config.port, knownHostsFile: path.join(config.dataDir, 'tunnel_known_hosts') });
    // ssh runs on a leash (see above); the channel to the leash is what tells it that this program is gone
    const child = spawn(process.execPath, [__filename, '--leash', ...sshArgs], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
    ssh = child;

    /** what this connection has printed: shown when it fails to do its job, as the reason */
    const heard = [];
    let announced = false;
    const explain = () => {
      for (const line of heard) console.error(`    ${line}`);
    };
    const silent = setTimeout(() => {
      if (announced) return;
      say('сервис до сих пор не назвал адрес. Вот что он ответил:');
      explain();
    }, SILENT_MS);

    for (const stream of [child.stdout, child.stderr]) {
      readline.createInterface({ input: stream }).on('line', line => {
        if (line.trim() && heard.length < HEARD_MAX) heard.push(line.trim());
        const url = addressIn(line);
        if (!url || stopping) return;
        announced = true;
        if (url !== tunnelAddress) say(tunnelAddress ? `адрес сменился: ${url}. Перезапускаю ретранслятор под новым.` : `адрес для Telegram: ${url}`);
        tunnelAddress = url;
        settle();
      });
    }
    child.on('exit', code => {
      clearTimeout(silent);
      if (ssh === child) ssh = null;
      if (stopping) return;
      if (code === NO_SSH) {
        console.error('Не найдена программа ssh. В Windows 10 и новее она включается в «Параметры → Приложения → Дополнительные компоненты → Клиент OpenSSH».');
        stop(1);
        return;
      }
      say(`туннель закрылся. Открываю заново через ${RETRY_MS / 1000} с; до тех пор городок в Telegram не откроется.`);
      if (!announced) {
        console.error('  Адрес он так и не выдал. Вот что ответила программа ssh:');
        explain();
      }
      setTimeout(() => {
        if (!stopping) openTunnel();
      }, RETRY_MS);
    });
  }

  async function stop(code) {
    if (stopping) return;
    stopping = true;
    // closing the channel is what makes the leash end ssh (ending the leash itself would leave ssh behind)
    if (ssh && ssh.connected) ssh.disconnect();
    await stopRelay();
    process.exit(code);
  }

  process.on('SIGINT', () => stop(0));
  process.on('SIGTERM', () => stop(0));
  // (started by the keeper: it stops when the keeper says so, or is gone)
  endWithStarter(() => stop(0));

  say('открываю временный адрес через localhost.run. Всё, что отдаёт ретранслятор, пойдёт через их серверы.');
  openTunnel();
}

if (process.argv[2] === '--leash') leash(process.argv.slice(3));
else main();
