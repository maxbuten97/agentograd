'use strict';

/**
 * What the keeper keeps running on this computer: the programs of the project, by name.
 *
 *   server     the local town (server.js)
 *   tunnel     the Telegram side under a temporary address: the tunnel, the relay and the bot (tunnel.js)
 *   collector  the collector that reports this computer's agents to a relay (collector.js)
 *
 * Each is started as it would be by hand, with the settings it has saved. One that has none (no
 * token for the bot, no code for the collector) says so and ends with code 2: the keeper then leaves
 * it alone, until it is told to start it anew.
 *
 * The environment the keeper was started in is the town's: PORT there is the port of the town. The
 * Telegram side listens on a port of its own, so it is not handed that PORT (nor HOST): where it
 * listens is said in its file of secrets, or is where a relay listens when nothing is said.
 */

const fs = require('fs');
const path = require('path');
const { readSecrets } = require('../server/secrets');

const ROOT = path.join(__dirname, '..');

/** The file of secrets of the project: the settings of its Telegram side. */
const SECRETS = '.env';

/**
 * name -> what it is called, its script, whether it takes the secrets of the project's .env file,
 * and which variables of the keeper's environment are not its own to take
 */
const PROGRAMS = {
  server: { title: 'городок', script: 'server.js', secrets: false, without: [] },
  tunnel: { title: 'Telegram', script: 'tunnel.js', secrets: true, without: ['PORT', 'HOST'] },
  collector: { title: 'сборщик', script: 'collector.js', secrets: false, without: [] },
};

/** A name that is none of the programs. */
class UnknownProgram extends Error {}

/** An environment without the variables named, by their names in either case (Windows takes them for one). */
const leftOut = (env, names) => (names.length ? Object.fromEntries(Object.entries(env).filter(([name]) => !names.includes(name.toUpperCase()))) : env);

/**
 * The environment a program of the keeper's finds itself in: the keeper's own, less what is not the
 * program's to take, and, for a program that takes the file of secrets, what the file says besides
 * (what is in the environment already comes first, as it does when Node reads such a file).
 * @param {keyof typeof PROGRAMS} name
 * @param {{env?: Record<string, string|undefined>, root?: string}} [options] the keeper's environment, and the folder of the project
 * @returns {Record<string, string|undefined>}
 */
function environmentOf(name, { env = process.env, root = ROOT } = {}) {
  const { secrets, without } = PROGRAMS[name];
  return { ...(secrets ? readSecrets(path.join(root, SECRETS)) : {}), ...leftOut(env, without) };
}

/**
 * @param {string[]} names which programs; none: all of them
 * @param {{root?: string, node?: string}} [options] the folder of the project, and the node that runs them
 * @returns {Array<{name: string, title: string, command: string, args: string[], without?: string[]}>} in the order
 *          of PROGRAMS, each once; `without`: the variables of the keeper's environment it is not handed
 * @throws {UnknownProgram}
 */
function programsFor(names, { root = ROOT, node = process.execPath } = {}) {
  const unknown = names.filter(name => !Object.prototype.hasOwnProperty.call(PROGRAMS, name));
  if (unknown.length) throw new UnknownProgram(`Нет такой программы: ${unknown.join(', ')}. Есть: ${Object.keys(PROGRAMS).join(', ')}.`);
  const wanted = names.length ? Object.keys(PROGRAMS).filter(name => names.includes(name)) : Object.keys(PROGRAMS);
  // (the file of secrets is named to node only where it exists: node refuses to start with one that does not)
  const secrets = fs.existsSync(path.join(root, SECRETS)) ? [`--env-file=${SECRETS}`] : [];
  return wanted.map(name => {
    const { title, script, secrets: takesSecrets, without } = PROGRAMS[name];
    return { name, title, command: node, args: [...(takesSecrets ? secrets : []), script], ...(without.length ? { without } : {}) };
  });
}

module.exports = { ROOT, SECRETS, PROGRAMS, programsFor, environmentOf, leftOut, UnknownProgram };
