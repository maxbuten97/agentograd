/**
 * Packs the collector into one file that the relay hands out (GET /collector.js), so that
 * anybody can run it with a single command and without the project folder:
 *
 *   curl -fsSL https://relay/collector.js | node - --code <code>
 *
 * The collector is made of ES modules written in TypeScript. The packed program carries them as
 * JavaScript (their types taken off: server/typescript.ts) and hands them to Node's own module
 * machinery as it asks for them (module.registerHooks): they are loaded and linked exactly as the
 * files of the project are, without ever being files. They keep the names they have in the project.
 *
 * The output is plain ASCII: it survives being piped through any shell, whatever its code page.
 */

import fs from 'fs';
import path from 'path';
import { isBuiltin } from 'module';
import { withoutTypes } from '../server/typescript.ts';

const SERVER_DIR = path.join(import.meta.dirname, '..', 'server');
/** Where the program begins (server/program.ts). What it is made of is found from here: nobody keeps a list. */
const ENTRY = 'program.ts';
/** The oldest Node.js that can run the packed program: the one whose module machinery takes sources that are no files. */
const NODE_MIN = '22.18';

/**
 * How a module names what it needs: in a statement that begins a line (import … from '…'; export …
 * from '…'; import '…';), or by import('…') where it is needed. A line of a comment (one that begins
 * with `*`, `//` or `/*`) names nothing.
 */
const STATEMENT = /^(?:import|export)\s(?:[^;'"]*?\sfrom\s+)?(['"])([^'"\n]+)\1\s*;/gm;
const LATER = /\bimport\(([^)]*)\)/g;
const COMMENT_LINE = /^\s*(?:\*|\/\/|\/\*)/;
const LITERAL = /^\s*(['"])([^'"\n]+)\1\s*$/;
const SIBLING = /^\.\/([\w-]+\.ts)$/;

const asciiOnly = (source: string) => source.replace(/[^\x00-\x7f]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);

/**
 * What a module asks for, by the names it writes.
 * @param name the module, for what is said when it asks for what cannot be told
 */
function askedBy(source: string, name: string): string[] {
  const asked = [...source.matchAll(STATEMENT)].map(found => found[2]);
  for (const line of source.split('\n')) {
    if (COMMENT_LINE.test(line)) continue;
    for (const [, argument] of line.matchAll(LATER)) {
      const literal = LITERAL.exec(argument);
      if (!literal) throw new Error(`the collector cannot be packed: ${name} asks for a module it names only when it runs: import(${argument.trim()})`);
      asked.push(literal[2]);
    }
  }
  return asked;
}

/**
 * The modules the collector is made of: its entry, whatever that asks for, and so on. A module may
 * ask only for files of its own folder (`./name.ts`) and for Node's own modules: the packed program has
 * nothing else to load from, so anything else is refused here, when the relay starts, and not on
 * somebody's computer. (What a module imports of types only is no asking: it goes with the types.)
 * @param dir the folder of the modules
 * @returns name -> the module as JavaScript, the entry first
 */
function collectorSources(dir: string): Map<string, string> {
  const sources = new Map<string, string>();
  const read = (name: string, askedFor: string) => {
    if (sources.has(name)) return;
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) throw new Error(`the collector cannot be packed: ${askedFor} asks for ./${name}, and there is no ${name} beside it`);
    let source;
    try {
      source = withoutTypes(fs.readFileSync(file, 'utf8'));
    } catch (failure) {
      throw new Error(`the collector cannot be packed: ${name} cannot be made into JavaScript: ${(failure as Error).message}`);
    }
    sources.set(name, source);
    for (const asked of askedBy(source, name)) {
      const sibling = SIBLING.exec(asked);
      if (sibling) read(sibling[1], name);
      else if (!isBuiltin(asked)) throw new Error(`the collector cannot be packed: ${name} asks for "${asked}", which is neither a file of its folder nor a part of Node`);
    }
  };
  read(ENTRY, 'the relay');
  return sources;
}

/**
 * @param defaultServer address of this relay, used when the collector is started without --server
 * @param from `dir`: the folder the collector's modules are in (the project's server/)
 */
function buildCollector(defaultServer: string, { dir = SERVER_DIR }: {dir?: string} = {}) {
  // (a source is written line by line, so that whoever is handed the program can read what it is made of)
  const modules = [...collectorSources(dir)].map(([name, source]) => `${JSON.stringify(name)}: [\n${source.split('\n').map(line => JSON.stringify(line)).join(',\n')}\n]`);
  const tooOld = `Сборщику Агентограда нужен Node.js ${NODE_MIN} или новее, а здесь `;
  return asciiOnly(`#!/usr/bin/env node
// Agentograd collector, packed by the relay. Source: the server/ folder of the project.
(function () {
  var modules = {
${modules.join(',\n')}
  };
  // (asked of the process itself: the program may be read as a script or as a module, by a pipe or from a file)
  var builtin = process.getBuiltinModule;
  var hooks = typeof builtin === 'function' ? builtin('node:module').registerHooks : null;
  if (typeof hooks !== 'function') {
    console.error(${JSON.stringify(tooOld)} + process.versions.node + '. https://nodejs.org');
    process.exit(1);
  }
  var ROOT = 'agentograd-collector:///';
  var own = function (url) { return url.indexOf(ROOT) === 0 && Object.prototype.hasOwnProperty.call(modules, url.slice(ROOT.length)); };
  hooks({
    resolve: function (specifier, context, next) {
      var from = context.parentURL || '';
      var url = specifier.indexOf(ROOT) === 0 ? specifier : from.indexOf(ROOT) === 0 && specifier.indexOf('./') === 0 ? new URL(specifier, from).href : null;
      if (url === null) return next(specifier, context);
      if (!own(url)) throw new Error('the packed collector holds no ' + specifier);
      return { url: url, format: 'module', shortCircuit: true };
    },
    load: function (url, context, next) {
      if (!own(url)) return next(url, context);
      return { format: 'module', source: modules[url.slice(ROOT.length)].join('\\n'), shortCircuit: true };
    },
  });
  // (run from a file, the program can name itself to a hook; piped into node, it is no file to name)
  var started = typeof __filename === 'string' ? __filename : process.argv[1];
  var self = typeof started === 'string' && builtin('node:fs').existsSync(started) ? builtin('node:path').resolve(started) : null;
  import(ROOT + ${JSON.stringify(ENTRY)}).then(function (program) {
    return program.run(process.argv.slice(2), { defaultServer: ${JSON.stringify(defaultServer)}, program: self });
  }).catch(function (err) {
    console.error(err);
    process.exit(1);
  });
})();
`);
}

export { buildCollector, collectorSources, NODE_MIN };
