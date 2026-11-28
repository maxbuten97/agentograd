/**
 * Whether files of the project have changed in nothing but their comments since a commit: the check
 * of the first stage of the move to TypeScript, in which types are written and corrected in comments
 * and the code that runs is to stay what it was, to the token.
 *
 * Each changed file is read as it was and as it is, by a parser of JavaScript (the TypeScript
 * compiler's own, in its classic form: the one an editor brings, or one named by the first argument),
 * and printed without its comments: the two printings are the same exactly when the code is.
 *
 *   node testkit/sameCode.js <typescript.js> [<commit>]     (the commit defaults to main)
 *
 * Ends with code 1 when the code of some file has changed, and says of each where it first differs.
 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';

const [compiler, since = 'main'] = process.argv.slice(2);
if (!compiler) {
  console.error('usage: node testkit/sameCode.js <path to typescript.js of a classic TypeScript (5 or 6)> [<commit>]');
  process.exit(2);
}
// (the compiler is a CommonJS program, named by where it lies on this computer)
const ts = createRequire(import.meta.url)(path.resolve(compiler));
const root = path.join(import.meta.dirname, '..');
const git = (...args) => execFileSync('git', ['-c', 'core.quotepath=false', ...args], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed });
/** The code of a file, without its comments and however it was laid out. */
const codeOf = (name, text) => printer.printFile(ts.createSourceFile(name, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS));

const changed = git('diff', '--name-only', '-z', since, '--', '*.js').split('\0').filter(Boolean);
const different = [];
let same = 0;
for (const name of changed) {
  const file = path.join(root, name);
  if (!fs.existsSync(file)) {
    different.push(`${name}: removed`);
    continue;
  }
  let before;
  try {
    before = git('show', `${since}:${name}`);
  } catch (err) {
    different.push(`${name}: new`);
    continue;
  }
  const was = codeOf(name, before).split('\n');
  const is = codeOf(name, fs.readFileSync(file, 'utf8')).split('\n');
  const at = was.findIndex((line, index) => line !== is[index]);
  if (at < 0 && was.length === is.length) {
    same++;
    continue;
  }
  const line = at < 0 ? was.length : at;
  different.push(`${name}: the code differs\n    was: ${(was[line] ?? '(nothing)').trim().slice(0, 160)}\n    is:  ${(is[line] ?? '(nothing)').trim().slice(0, 160)}`);
}

console.log(`files changed since ${since}: ${changed.length}; changed in their comments alone: ${same}`);
if (different.length) {
  console.log(`changed in their code: ${different.length}`);
  for (const one of different) console.log(`  ${one}`);
  process.exit(1);
}
