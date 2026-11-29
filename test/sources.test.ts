// What the sources say must be seen. A character nobody can see (a mark that turns the direction of
// the text around, a zero-width one, a control, a line separator that is no line break) reads as
// nothing and means something: where one is needed, in a test of how such characters are handled,
// it is written as an escape.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..');
/** Folders that are not the project's own text: what the programs write, and what tools keep there. */
const NOT_SOURCES = new Set(['node_modules', 'data', '.git', '.claude', 'graphify-out']);
const TEXT = /\.(?:ts|js|mjs|cjs|json|html|css|md)$/;
/** A module of the project: TypeScript, as all of them are. (A file of declarations alone is no module: it runs nowhere.) */
const isModule = (file: string) =>/\.ts$/.test(file) && !/\.d\.ts$/.test(file);

function sourcesIn(dir: string): string[] {
  const files: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (NOT_SOURCES.has(entry.name)) continue;
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...sourcesIn(file));
    else if (TEXT.test(entry.name)) files.push(file);
  }
  return files;
}

test('no source holds a character that cannot be seen', () => {
  const files = sourcesIn(ROOT);
  assert.ok(files.length > 60, `only ${files.length} sources were found: the search is looking in the wrong place`);
  const found: string[] = [];
  for (const file of files) {
    fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      for (const character of line.replace(/\r$/, '')) {
        const code = character.codePointAt(0)!;
        // (a tab is a control one can see the effect of; U+FFFD is what is left of a character that was lost)
        if (code !== 9 && (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(character) || code === 0xFFFD)) {
          found.push(`${path.relative(ROOT, file)}:${i + 1} U+${code.toString(16).toUpperCase().padStart(4, '0')}`);
        }
      }
    });
  }
  assert.deepEqual(found, []);
});

// ---------------------------------------------------------------------------------------------
// What a module asks for, it uses
// ---------------------------------------------------------------------------------------------

import { codeOf, unusedNames } from '../testkit/code.ts';

test('the reading of the sources tells code from what is not code', () => {
  const sample = [
    "import { used, unused, renamed as other } from './one.js';",
    "import whole from './two.js';",
    "import * as everything from './three.js';",
    "const { kept, dropped, long: short } = require('four');",
    'const {',
    '  first, second,',
    "} = require('five');",
    "const path = require('node:path');",
    "// dropped, unused and whole are named in a comment",
    "const text = 'dropped unused whole'; /* and second */",
    'const pattern = /unused|whole\\/second/g;',
    'console.log(used, other, kept, short, first, `${path.sep} and ${everything.name}: dropped`, { ...kept }, text.second, pattern);',
  ].join('\n');
  assert.deepEqual(unusedNames(sample), ['unused', 'dropped', 'second', 'whole']);
  assert.deepEqual(unusedNames("const { a } = require('x');\nmodule.exports = { a };"), []);
  assert.deepEqual(unusedNames("const { a } = require('x');\nconst b = { a: 1 }.a;"), [], 'a name that is also the key of something counts as used: this reading is rough');
  const code = codeOf("const a = 'one'; // two\nconst b = `three ${a + `four ${a}`} five`; /* six */ const c = /seven/.test(a) ? a / 2 : 0;");
  for (const word of ['one', 'two', 'three', 'four', 'five', 'six', 'seven']) assert.ok(!code.includes(word), `${word} is no code`);
  assert.equal((code.match(/\ba\b/g) || []).length, 5, code);
  assert.equal(code.split('\n').length, 2, 'the lines stay where they were');
});

test('no module requires or imports a name it does not use', () => {
  const files = sourcesIn(ROOT).filter(isModule);
  assert.ok(files.length > 100, `only ${files.length} modules were found: the search is looking in the wrong place`);
  const found = files.flatMap(file => unusedNames(fs.readFileSync(file, 'utf8')).map(name => `${path.relative(ROOT, file)}: ${name}`));
  assert.deepEqual(found, []);
  assert.deepEqual(unusedNames("import type { Used, Unused } from './types.ts';\nconst a: Used = null;"), ['Unused'], 'the types a module imports are names it imports, like any other');
});

// ---------------------------------------------------------------------------------------------
// The modules are TypeScript that runs as it is written
// ---------------------------------------------------------------------------------------------

/** What a module imports, statement by statement: [whether it is of types alone, what is between `import` and `from`, the module named]. */
function importsOf(source: string) {
  return [...source.matchAll(/^import\s+(type\s+)?([^;'"]*?)\s*from\s+(['"])([^'"\n]+)\3\s*;/gm)].map(([, typesOnly, names, , from]) => ({ typesOnly: Boolean(typesOnly), names, from }));
}

test('no JavaScript is left among the modules of the project, and every module names the others by their files', () => {
  const left = sourcesIn(ROOT).filter(file => /\.(?:js|mjs|cjs)$/.test(file)).map(file => path.relative(ROOT, file));
  assert.deepEqual(left, [], 'a file of JavaScript beside the TypeScript: which of the two would be run?');
  const odd = [];
  for (const file of sourcesIn(ROOT).filter(isModule)) {
    for (const { from } of importsOf(fs.readFileSync(file, 'utf8'))) {
      // (Node takes a module by the very name of its file: no extension is guessed, none is rewritten)
      if (from.startsWith('.') && !fs.existsSync(path.resolve(path.dirname(file), from))) odd.push(`${path.relative(ROOT, file)}: ${from}`);
    }
  }
  assert.deepEqual(odd, []);
});

test('types are imported as types: what is left of a module when its types are taken off imports only what runs', () => {
  // Node takes the types off a module without looking at what its names mean: `import type { A }` goes
  // whole, `import { type A }` leaves an import of the module behind — which would then be loaded when
  // the program runs: by a browser, from a folder the page is not served from; by an installed program,
  // from a folder that did not travel with it.
  const found = [];
  let seen = 0;
  for (const file of sourcesIn(ROOT).filter(isModule)) {
    const name = path.relative(ROOT, file).split(path.sep).join('/');
    for (const { typesOnly, names, from } of importsOf(fs.readFileSync(file, 'utf8'))) {
      seen++;
      if (/(?:^|[{,]\s*)type\s+[\w$]/.test(names)) found.push(`${name}: a type among the names it imports from ${from}: import type { … } says the same and leaves nothing behind`);
      if (typesOnly) continue;
      const target = from.startsWith('.') ? path.relative(ROOT, path.resolve(path.dirname(file), from)).split(path.sep).join('/') : null;
      if (target === null) continue;
      // what runs takes nothing from what describes: the descriptions of types travel nowhere
      if (target.startsWith('types/')) found.push(`${name}: imports ${from} as if it ran: it is a description of types`);
      // the page is served from its own folder, and the program travels without its tests
      if (name.startsWith('public/') && !target.startsWith('public/js/')) found.push(`${name}: a module of the page imports ${from}, which no browser is handed`);
      if (/^(?:server|relay|keeper)\/|^[^/]+\.ts$/.test(name) && /^(?:test|testkit)\//.test(target)) found.push(`${name}: a part of the program imports ${from}, which does not travel with it`);
    }
  }
  assert.ok(seen > 400, `only ${seen} imports were found: the search is looking for the wrong thing`);
  assert.deepEqual(found, []);
});
