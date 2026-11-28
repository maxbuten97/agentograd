/**
 * Whether files of the project have changed, since a commit, in nothing but their types and their
 * comments: the check of the move to TypeScript, in which types are written into the code and the
 * code that runs is to stay what it was, to the token.
 *
 * Each file is read as it was and as it is, its types are taken off (the way Node takes them off to
 * run it: server/typescript.ts), and what is left is read by a parser of JavaScript (the TypeScript
 * compiler's own, in its classic form: the one an editor brings, named by the first argument) and
 * compared token by token, each token in its place in the tree the parser builds of the code.
 * Comments are no tokens; `x => …` and `(x) => …` are the same code; and so are `(x).y` and `x.y`:
 * brackets that only hold an expression together are left out, since the tree says what they said
 * (`(x as Thing).y` is `(x).y` once its type is taken off, and `(a + b) * c` stays another tree
 * than `a + b * c`).
 *
 *   node testkit/sameCode.ts <typescript.js> [<commit>] [--renamed]     (the commit defaults to main)
 *
 * --renamed: the files of the project were called .js at that commit and are called .ts now. A file
 * is then compared with what it was under its earlier name, and a string that names a file by .js
 * counts as the same string naming it by .ts.
 *
 * Ends with code 1 when the code of some file has changed, and says of each where it first differs.
 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { withoutTypes } from '../server/typescript.ts';

const given = process.argv.slice(2);
const renamed = given.includes('--renamed');
const [compiler, since = 'main'] = given.filter(word => word !== '--renamed');
if (!compiler) {
  console.error('usage: node testkit/sameCode.ts <path to typescript.js of a classic TypeScript (5 or 6)> [<commit>] [--renamed]');
  process.exit(2);
}
// (the compiler is a CommonJS program, named by where it lies on this computer)
const ts = createRequire(import.meta.url)(path.resolve(compiler));
const root = path.join(import.meta.dirname, '..');
const git = (...args: string[]): string => execFileSync('git', ['-c', 'core.quotepath=false', ...args], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

/** Where a part of the tree begins (with its kind) and where it ends: said among the tokens, so that the same tokens in another tree are another code. */
const OPENS = '‹';
const CLOSES = '›';
const isMark = (token: string): boolean => token.startsWith(OPENS) || token === CLOSES;

/** The code of a file as the tokens it is made of, each in its place in the tree; comments left out. */
function tokensOf(name: string, code: string): string[] {
  const source = ts.createSourceFile(name, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const tokens: string[] = [];
  const visit = (node: any, skipped: Set<any>): void => {
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) return;
    if (skipped.has(node)) return;
    const children = node.getChildren(source);
    if (!children.length) {
      const text = node.getText(source);
      // (a string, or a piece of a template between its `${…}` parts)
      if (text) tokens.push(renamed && /^['"`}]/.test(text) ? text.replace(/\.js\b/g, '.ts') : text);
      return;
    }
    // brackets round an expression: what they hold together the tree holds together without them
    if (ts.isParenthesizedExpression(node)) {
      visit(node.expression, skipped);
      return;
    }
    // (x) => … is x => …: the brackets round the one plain name are no part of what is compared
    const one = ts.isArrowFunction(node) && node.parameters.length === 1 ? node.parameters[0] : null;
    const plain = one && ts.isIdentifier(one.name) && !one.initializer && !one.dotDotDotToken;
    const brackets = plain ? children.filter((child: any) => child.kind === ts.SyntaxKind.OpenParenToken || child.kind === ts.SyntaxKind.CloseParenToken) : [];
    // (a step of a chain that ends at the first `?.` with nothing behind it is told from a step outside
    // the chain: `a?.b.c` and `(a?.b).c` are different code)
    tokens.push(`${OPENS}${ts.SyntaxKind[node.kind]}${node.flags & ts.NodeFlags.OptionalChain ? '?' : ''}`);
    for (const child of children) visit(child, new Set(brackets));
    tokens.push(CLOSES);
  };
  visit(source, new Set());
  return tokens;
}

/** What a file was at the commit: under its name, or (where the files were renamed since) under its earlier one. */
function was(name: string): string | null {
  for (const earlier of renamed ? [name, name.replace(/\.ts$/, '.js'), name.replace(/\.ts$/, '.d.ts')] : [name]) {
    try {
      // (asked quietly: that a file was not there under some name is an answer, not a failure to be told of)
      return execFileSync('git', ['-c', 'core.quotepath=false', 'show', `${since}:${earlier}`], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (err) {
      // (not there under that name)
    }
  }
  return null;
}

/** A source as JavaScript: what Node would run of it. (What was JavaScript already is that.) */
const runs = (name: string, text: string): string => (text.includes('\u0000') ? '' : withoutTypes(text));

const tracked = git('ls-files', '-z', '--', '*.ts').split('\0').filter(name => name && !name.endsWith('.d.ts'));
const untracked = git('ls-files', '-z', '--others', '--exclude-standard', '--', '*.ts').split('\0').filter(Boolean);
const different: string[] = [];
const fresh: string[] = [];
let same = 0;
for (const name of [...tracked, ...untracked]) {
  const file = path.join(root, name);
  if (!fs.existsSync(file)) continue;
  const before = was(name);
  if (before === null) {
    fresh.push(name);
    continue;
  }
  const then = tokensOf(name, runs(name, before));
  const now = tokensOf(name, runs(name, fs.readFileSync(file, 'utf8')));
  const at = then.findIndex((token, index) => token !== now[index]);
  if (at < 0 && then.length === now.length) {
    same++;
    continue;
  }
  const from = at < 0 ? then.length : at;
  // (shown as code: the tokens before the place and after it, without the marks of the tree)
  const around = (tokens: string[]): string => [...tokens.slice(0, from).filter(token => !isMark(token)).slice(-6), ...tokens.slice(from).filter(token => !isMark(token)).slice(0, 10)].join(' ').slice(0, 170);
  const words = then.slice(0, from).filter(token => !isMark(token)).length;
  different.push(`${name}: the code differs at its token ${words + 1}\n    was: … ${around(then)}\n    is:  … ${around(now)}`);
}

console.log(`files compared with ${since}: ${same + different.length}; the same code: ${same}; new files: ${fresh.length}${fresh.length ? ` (${fresh.join(', ')})` : ''}`);
if (different.length) {
  console.log(`changed in their code: ${different.length}`);
  for (const one of different) console.log(`  ${one}`);
  process.exit(1);
}
