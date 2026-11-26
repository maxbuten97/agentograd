'use strict';

/**
 * The types the project documents agree with its code: the compiler says so (npm run typecheck).
 * Kept among the tests so that whoever runs them hears of a disagreement — a layer that takes a
 * sheet for something else than the layer that made it — the way they hear of a failed test.
 *
 * The compiler is a tool of development (npm install brings it; the program itself needs nothing
 * installed): where it is not there, these tests are skipped, and say why.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const COMPILER = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
const skip = !fs.existsSync(COMPILER) && 'the compiler is a tool of development: "npm install" brings it';

/** The projects the compiler checks, each in its own surroundings: Node for the programs, a browser for the page. */
const PROJECTS = [
  ['the programs (server, relay, keeper)', 'tsconfig.json'],
  ['the page', 'tsconfig.page.json'],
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
