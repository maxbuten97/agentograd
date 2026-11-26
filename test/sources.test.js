'use strict';

// What the sources say must be seen. A character nobody can see (a mark that turns the direction of
// the text around, a zero-width one, a control, a line separator that is no line break) reads as
// nothing and means something: where one is needed, in a test of how such characters are handled,
// it is written as an escape.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
/** Folders that are not the project's own text: what the programs write, and what tools keep there. */
const NOT_SOURCES = new Set(['node_modules', 'data', '.git', '.claude', 'graphify-out']);
const TEXT = /\.(?:js|mjs|cjs|json|html|css|md)$/;

function sourcesIn(dir) {
  const files = [];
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
  const found = [];
  for (const file of files) {
    fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      for (const character of line.replace(/\r$/, '')) {
        const code = character.codePointAt(0);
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

const { codeOf, unusedNames } = require('../testkit/code');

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
  const files = sourcesIn(ROOT).filter(file => /\.(?:js|mjs|cjs)$/.test(file));
  assert.ok(files.length > 100, `only ${files.length} modules were found: the search is looking in the wrong place`);
  const found = files.flatMap(file => unusedNames(fs.readFileSync(file, 'utf8')).map(name => `${path.relative(ROOT, file)}: ${name}`));
  assert.deepEqual(found, []);
});
