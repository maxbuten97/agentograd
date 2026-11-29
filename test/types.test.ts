/**
 * The types the project documents agree with its code: the compiler says so (npm run typecheck).
 * Kept among the tests so that whoever runs them hears of a disagreement — a layer that takes a
 * sheet for something else than the layer that made it — the way they hear of a failed test.
 *
 * The compiler is a tool of development (npm install brings it; the program itself needs nothing
 * installed): where it is not there, these tests are skipped, and say why.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';

const ROOT = path.join(import.meta.dirname, '..');
const COMPILER = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
const skip = !fs.existsSync(COMPILER) && 'the compiler is a tool of development: "npm install" brings it';

/**
 * The projects the compiler checks, each in its own surroundings: Node for the programs, a browser for
 * the page, both for the tests (which run the programs, and the page without a browser).
 */
const PROJECTS = [
  ['the programs (server, relay, keeper)', 'tsconfig.json'],
  ['the page', 'tsconfig.page.json'],
  ['the tests and their kit', 'tsconfig.test.json'],
];

for (const [what, config] of PROJECTS) {
  test(`the types of ${what} agree with the code`, { skip }, () => {
    const run = spawnSync(process.execPath, [COMPILER, '-p', config, '--pretty', 'false'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true });
    const remarks = String(run.stdout || '').split('\n').filter(line => /error TS\d+/.test(line));
    assert.deepEqual(remarks.slice(0, 15), [], `the compiler has ${remarks.length} remark(s); the first are shown`);
    assert.equal(run.status, 0, String(run.stderr || run.stdout).slice(0, 2000));
  });
}

test('every project the compiler checks is one that "npm run typecheck" runs', () => {
  const { scripts } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  for (const [, config] of PROJECTS) assert.ok(scripts.typecheck.includes(`-p ${config.split(path.sep).join('/')}`), config);
});

test('every project is checked strictly: none turns the strictness of the common settings off, or any part of it', () => {
  const settingsOf = (config: string) => JSON.parse(fs.readFileSync(path.join(ROOT, config), 'utf8')).compilerOptions || {};
  assert.equal(settingsOf('tsconfig.base.json').strict, true);
  for (const [, config] of PROJECTS) {
    const loosened = Object.entries(settingsOf(config)).filter(([name, value]) => (name === 'strict' || /^(strict[A-Z]|noImplicit|useUnknownInCatch|alwaysStrict)/.test(name)) && value === false);
    assert.deepEqual(loosened, [], config);
  }
});
