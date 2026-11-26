'use strict';

/**
 * Packs the collector into one file that the relay hands out (GET /collector.js), so that
 * anybody can run it with a single command and without the project folder:
 *
 *   curl -fsSL https://relay/collector.js | node - --code <code>
 *
 * The output is plain ASCII: it survives being piped through any shell, whatever its code page.
 */

const fs = require('fs');
const path = require('path');
const { isBuiltin } = require('module');

const SERVER_DIR = path.join(__dirname, '..', 'server');
/** Where the program begins (server/program.js). What it is made of is found from here: nobody keeps a list. */
const ENTRY = 'program';

const ASKED = /\brequire\(\s*(['"])([^'"]+)\1\s*\)/g;
const SIBLING = /^\.\/([\w-]+)$/;

const asciiOnly = source => source.replace(/[^\x00-\x7f]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);

/**
 * The modules the collector is made of: its entry, whatever that asks for, and so on. A module may
 * ask only for files of its own folder (`./name`) and for Node's own modules: the packed program has
 * nothing else to load from, so anything else is refused here, when the relay starts, and not on
 * somebody's computer.
 * @param {string} dir the folder of the modules
 * @returns {Map<string, string>} name -> source, the entry first
 */
function collectorSources(dir) {
  const sources = new Map();
  const read = (name, askedBy) => {
    if (sources.has(name)) return;
    const file = path.join(dir, `${name}.js`);
    if (!fs.existsSync(file)) throw new Error(`the collector cannot be packed: ${askedBy} asks for ./${name}, and there is no ${name}.js beside it`);
    const source = fs.readFileSync(file, 'utf8');
    sources.set(name, source);
    for (const [, , asked] of source.matchAll(ASKED)) {
      const sibling = SIBLING.exec(asked);
      if (sibling) read(sibling[1], `${name}.js`);
      else if (!isBuiltin(asked)) throw new Error(`the collector cannot be packed: ${name}.js asks for "${asked}", which is neither a file of its folder nor a part of Node`);
    }
  };
  read(ENTRY, 'the relay');
  return sources;
}

/**
 * @param {string} defaultServer address of this relay, used when the collector is started without --server
 * @param {{dir?: string}} [from] `dir`: the folder the collector's modules are in (the project's server/)
 */
function buildCollector(defaultServer, { dir = SERVER_DIR } = {}) {
  const definitions = [...collectorSources(dir)].map(([name, source]) => `${JSON.stringify(`./${name}`)}: function (module, exports, require) {\n${source}\n}`);
  return asciiOnly(`#!/usr/bin/env node
// Agentograd collector, packed by the relay. Source: the server/ folder of the project.
(function () {
  var definitions = {
${definitions.join(',\n')}
  };
  var loaded = {};
  function load(name) {
    if (!Object.prototype.hasOwnProperty.call(definitions, name)) return require(name);
    if (!loaded[name]) {
      loaded[name] = { exports: {} };
      definitions[name](loaded[name], loaded[name].exports, load);
    }
    return loaded[name].exports;
  }
  // (run from a file, the program can name itself to a hook; piped into node, it is no file to name)
  var self = typeof __filename === 'string' && require('fs').existsSync(__filename) ? __filename : null;
  load('./program').run(process.argv.slice(2), { defaultServer: ${JSON.stringify(defaultServer)}, program: self });
})();
`);
}

module.exports = { buildCollector };
