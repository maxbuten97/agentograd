'use strict';

/**
 * A temporary public https address through localhost.run: what to start, and how to read the
 * address out of what the service prints. Used by tunnel.js in the project folder.
 */

const SERVICE = 'nokey@localhost.run';

/** Colour and cursor codes a terminal program mixes into its output. */
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;

/**
 * The service announces a tunnel like this (and again whenever the free address is changed):
 *   0f62….app.lhr.life tunneled with tls termination, https://0f62….app.lhr.life
 * Only an https address on the service's own domain is taken: what is read here is handed to
 * Telegram as the address of the Mini App.
 */
const ANNOUNCEMENT = /tunneled with tls termination,\s+(https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.lhr\.life)(?![a-z0-9.-])/i;

/**
 * @param {string} line a line of the service's output
 * @returns {string|null} the public address it announces, if it announces one
 */
function addressIn(line) {
  const found = ANNOUNCEMENT.exec(String(line).replace(ANSI, ''));
  return found ? found[1].toLowerCase() : null;
}

/** A path as ssh's options take it: forward slashes, quoted (a path may hold spaces). */
const optionPath = file => `"${file.replace(/\\/g, '/')}"`;

/**
 * Arguments of the ssh client for a tunnel to the relay on this computer.
 * No key of the person is offered to the service and their own list of known hosts is not touched.
 * @param {{port: number, knownHostsFile: string}} options
 * @returns {string[]}
 */
function sshArguments({ port, knownHostsFile }) {
  const options = {
    StrictHostKeyChecking: 'accept-new',
    UserKnownHostsFile: optionPath(knownHostsFile),
    PubkeyAuthentication: 'no',
    ServerAliveInterval: 30,
    ServerAliveCountMax: 3,
    ExitOnForwardFailure: 'yes',
    ConnectTimeout: 20,
  };
  return [...Object.entries(options).flatMap(([name, value]) => ['-o', `${name}=${value}`]), '-R', `80:127.0.0.1:${port}`, SERVICE];
}

module.exports = { addressIn, sshArguments };
