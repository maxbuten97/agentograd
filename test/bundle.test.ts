/**
 * relay/bundle.ts: the collector packed into one file that the relay hands out.
 *
 * The packed program is really started here (`node - --help`, the program on standard input).
 * It is given a temporary home directory, so that even a faulty collector could not touch the
 * settings of whoever runs the tests; the real ~/.agentograd.json is checked all the same.
 */

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { isBuiltin } from 'node:module';
import { spawnSync } from 'node:child_process';

import { buildCollector, collectorSources } from '../relay/bundle.ts';
import { ROOT, SETTINGS_NAME, REAL_SETTINGS, environment, snapshot } from '../testkit/programs.ts';

const SERVER = 'https://relay.example.test:8443';
const USAGE_FLAGS = ['--code', '--server', '--detail', '--forget', '--help'];

let sandbox: string;
let homes = 0;

before(() => {
  sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'agentograd-bundle-'));
  fs.mkdirSync(path.join(sandbox, 'elsewhere'));
});

after(() => {
  fs.rmSync(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** An empty home directory for one run of the collector. */
function freshHome() {
  const home = path.join(sandbox, `home-${++homes}`);
  fs.mkdirSync(home);
  return home;
}

const spawnOptions = (home: string) => ({ env: environment(home), encoding: 'utf8' as const, timeout: 60000, windowsHide: true });

/** Starts the packed collector the way people do: the program on standard input, outside the project folder. */
function runPacked(source: string, args: string[], home: string) {
  return spawnSync(process.execPath, ['-', ...args], { ...spawnOptions(home), input: source, cwd: path.join(sandbox, 'elsewhere') });
}

/** Starts the packed collector as whoever has saved it does: from a file of its own, in a folder that is no project. */
function runSaved(source: string, args: string[], home: string) {
  const file = path.join(sandbox, 'elsewhere', 'saved-collector.js');
  fs.writeFileSync(file, source);
  try {
    return spawnSync(process.execPath, [file, ...args], { ...spawnOptions(home), cwd: path.join(sandbox, 'elsewhere') });
  } finally {
    fs.rmSync(file, { force: true });
  }
}

/** The modules a packed program holds, by their names, in the order they are held in. */
const packedNames = (packed: string) => [...packed.matchAll(/^"([\w-]+\.ts)": \[$/gm)].map(match => match[1]);

/** Starts collector.ts of the project. */
function runOriginal(args: string[], home: string) {
  return spawnSync(process.execPath, [path.join(ROOT, 'collector.ts'), ...args], { ...spawnOptions(home), cwd: path.join(sandbox, 'elsewhere') });
}

const describeRun = (result: ReturnType<typeof runPacked>) => `status ${result.status}, signal ${result.signal}, error ${result.error && result.error.message}\nstdout: ${result.stdout}\nstderr: ${result.stderr}`;

describe('buildCollector: the text', () => {
  test('is pure ASCII, although the sources are not', () => {
    const sources = ['collector', 'toolCatalog'].map(name => fs.readFileSync(path.join(ROOT, 'server', `${name}.ts`), 'utf8'));
    assert.ok(sources.every(source => /[^\x00-\x7f]/.test(source)), 'the collector sources hold non-ASCII text (otherwise this test proves nothing)');
    const packed = buildCollector(SERVER);
    assert.equal(typeof packed, 'string');
    assert.ok(packed.length > 10000);
    assert.equal(/[^\x00-\x7f]/.exec(packed), null);
  });

  test('is pure ASCII also when the address of the relay is not', () => {
    const address = 'https://пример.рф/городок — ☃ 😀';
    const packed = buildCollector(address);
    assert.equal(/[^\x00-\x7f]/.exec(packed), null);
    const literal = /defaultServer: ("(?:[^"\\]|\\.)*")/.exec(packed);
    assert.ok(literal, 'the default server is written as a string literal');
    assert.equal(JSON.parse(literal[1]), address, 'and reads back as the same address');
  });

  test('contains the default server address', () => {
    const packed = buildCollector(SERVER);
    assert.ok(packed.includes(SERVER));
    assert.ok(packed.includes(`defaultServer: ${JSON.stringify(SERVER)}`));
    assert.ok(!buildCollector('https://other.example.test').includes(SERVER));
  });

  test('is a program that compiles', () => {
    assert.doesNotThrow(() => new vm.Script(buildCollector(SERVER), { filename: 'collector.js' }));
  });

  test('holds every module it asks for, so it needs nothing but Node', () => {
    const held = packedNames(buildCollector(SERVER));
    const sources = collectorSources(path.join(ROOT, 'server'));
    assert.deepEqual(held, [...sources.keys()], 'what is packed is what was found, in that order');
    assert.ok(held.length >= 5 && held.includes('collector.ts'), `modules found in the bundle: ${held.join(', ')}`);
    let asked = 0;
    for (const [name, source] of sources) {
      // (as the project writes them: a statement ends with the name of what it imports; a part that is loaded later is named where it is)
      for (const [, later, imported] of source.matchAll(/\bimport\('([^']+)'\)|\bfrom '([^']+)';$/gm)) {
        const what = later || imported;
        asked++;
        assert.ok(what.startsWith('.') ? held.includes(what.slice(2)) : isBuiltin(what), `${name} asks for ${what}, which is neither packed nor a part of Node`);
      }
    }
    assert.ok(asked > 50, `only ${asked} imports were found: the search is looking for the wrong thing`);
  });

  test('a hostile address cannot change the program', () => {
    const address = 'https://x.test/"});console.log("INJECTED");process.exit(7);({//\n\'`${process.exit(8)}`\\\u2028</script>';
    const packed = buildCollector(address);
    assert.doesNotThrow(() => new vm.Script(packed, { filename: 'collector.js' }));
    const home = freshHome();
    const result = runPacked(packed, ['--help'], home);
    assert.equal(result.status, 0, describeRun(result));
    assert.ok(!result.stdout.includes('INJECTED'));
    assert.equal(result.stdout, runPacked(buildCollector(SERVER), ['--help'], home).stdout);
  });
});

describe('buildCollector: the program, started with `node - --help`', () => {
  test('prints the usage, exits with 0 and neither creates nor changes the settings file', () => {
    const real = snapshot(REAL_SETTINGS);
    const home = freshHome();
    const result = runPacked(buildCollector(SERVER), ['--help'], home);

    assert.equal(result.error, undefined, describeRun(result));
    assert.equal(result.status, 0, describeRun(result));
    for (const flag of USAGE_FLAGS) assert.ok(result.stdout.includes(flag), `the usage mentions ${flag}\n${describeRun(result)}`);

    assert.deepEqual(fs.readdirSync(home), [], 'nothing was written to the home directory');
    assert.deepEqual(snapshot(REAL_SETTINGS), real, `${REAL_SETTINGS}: existence and modification time are unchanged`);
  });

  test('-h does the same', () => {
    const real = snapshot(REAL_SETTINGS);
    const home = freshHome();
    const result = runPacked(buildCollector(SERVER), ['-h'], home);
    assert.equal(result.status, 0, describeRun(result));
    assert.equal(result.stdout, runPacked(buildCollector(SERVER), ['--help'], home).stdout);
    assert.deepEqual(fs.readdirSync(home), []);
    assert.deepEqual(snapshot(REAL_SETTINGS), real);
  });

  test('--help leaves an existing settings file exactly as it was', () => {
    const real = snapshot(REAL_SETTINGS);
    const home = freshHome();
    const file = path.join(home, SETTINGS_NAME);
    const content = JSON.stringify({ code: 'ag1.zz.1.not-a-real-code', server: 'https://old.example.test', detail: 'none', machine: 'machine-of-the-test' });
    fs.writeFileSync(file, content);
    const longAgo = new Date('2020-01-02T03:04:05Z');
    fs.utimesSync(file, longAgo, longAgo);
    const saved = snapshot(file);

    for (const args of [['--help'], ['--help', '--code', 'ag1.yy.2.another', '--server', 'https://new.example.test', '--detail', 'full'], ['--detail=full', '-h']]) {
      const result = runPacked(buildCollector(SERVER), args, home);
      assert.equal(result.status, 0, describeRun(result));
      assert.ok(result.stdout.includes('--code'), describeRun(result));
      assert.equal(fs.readFileSync(file, 'utf8'), content, `after ${args.join(' ')}`);
      assert.deepEqual(snapshot(file), saved, `after ${args.join(' ')}`);
      assert.deepEqual(fs.readdirSync(home), [SETTINGS_NAME]);
    }
    assert.deepEqual(snapshot(REAL_SETTINGS), real);
  });

  test('prints the same usage as collector.ts of the project: nothing was lost in packing', () => {
    const home = freshHome();
    const packed = runPacked(buildCollector(SERVER), ['--help'], home);
    const original = runOriginal(['--help'], home);
    assert.equal(original.status, 0, describeRun(original));
    assert.equal(packed.stdout, original.stdout);
    assert.match(packed.stdout, /[Ѐ-ӿ]{4,}/, 'the usage is in Russian: the escaped text was read back');
    assert.deepEqual(fs.readdirSync(home), []);
  });

  test('a mistake in the parameters is explained and ends with 2, writing nothing', () => {
    const real = snapshot(REAL_SETTINGS);
    const home = freshHome();
    for (const args of [['--frobnicate'], ['--code'], ['--detail='], ['help']]) {
      const result = runPacked(buildCollector(SERVER), args, home);
      assert.equal(result.status, 2, `${args.join(' ')}\n${describeRun(result)}`);
      assert.ok(result.stderr.includes('--code'), `the usage is shown\n${describeRun(result)}`);
      assert.deepEqual(fs.readdirSync(home), []);
    }
    assert.deepEqual(snapshot(REAL_SETTINGS), real);
  });

  test('started without a code it says that one is needed and ends with 2, writing nothing', t => {
    const real = snapshot(REAL_SETTINGS);
    const home = freshHome();
    const packed = buildCollector(SERVER);
    // The usage names the settings file: this shows where the started program looks for it.
    // Without a code the collector reads that file, so this run is made only when it is the temporary one.
    if (!runPacked(packed, ['--help'], home).stdout.includes(path.join(home, SETTINGS_NAME))) {
      t.skip('the home directory of the started program could not be redirected');
      return;
    }
    for (const args of [[], ['--detail', 'none'], ['--server', 'https://relay.example.test']]) {
      const result = runPacked(packed, args, home);
      assert.equal(result.status, 2, `${args.join(' ')}\n${describeRun(result)}`);
      assert.ok(result.stderr.includes('--code'), describeRun(result));
      assert.equal(result.stdout, '', describeRun(result));
      assert.deepEqual(fs.readdirSync(home), []);
    }
    assert.deepEqual(snapshot(REAL_SETTINGS), real);
  });
});

describe('buildCollector: what it is made of', () => {
  let folders = 0;

  /** A folder of modules of the test's own: name of the file -> source. */
  function modules(files: Record<string, string>) {
    const dir = path.join(sandbox, `modules-${++folders}`);
    fs.mkdirSync(dir);
    for (const [name, source] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), source);
    return dir;
  }

  test('nobody keeps a list: whatever the entry reaches is packed, and nothing else of its folder', () => {
    const dir = modules({
      // (TypeScript, as the modules of the project are: the types — and what is imported of types alone, from wherever — go, the code stays)
      'program.ts': "import { name } from './first.ts';\nimport path from 'node:path';\nimport type { Fact } from '../types/facts.ts';\ninterface Options { defaultServer?: string; fact?: Fact }\nexport function run(args: string[], options: Options): void {\n  console.log(name, path.sep.length, JSON.stringify(args), options.defaultServer, import.meta.url);\n}\n",
      'first.ts': 'import {\n  name as second,\n} from "./second.ts";\nimport os from \'os\';\nexport const name: string = `first+${second}+${typeof os.homedir}`;\n',
      // (a part that is asked for where it is needed, and not at the top)
      'second.ts': "const third = await import( './third.ts' );\nexport const name = (third.name as string) + '!';\n",
      'third.ts': "export const name = 'third';\n",
      'unused.ts': "throw new Error('a module nobody asked for was loaded');\n",
    });
    const packed = buildCollector(SERVER, { dir });
    assert.deepEqual(packedNames(packed), ['program.ts', 'first.ts', 'second.ts', 'third.ts']);
    assert.equal(/\binterface\b|import type|: string\b| as string/.test(packed), false, 'what is handed out is JavaScript: nothing of the types is left in it');
    for (const run of [runPacked(packed, ['--flag', 'значение'], freshHome()), runSaved(packed, ['--flag', 'значение'], freshHome())]) {
      assert.equal(run.status, 0, describeRun(run));
      assert.equal(run.stderr, '', 'nothing is said beside what the program says: no warning of Node either');
      assert.equal(run.stdout.trim(), `first+third!+function 1 ["--flag","значение"] ${SERVER} agentograd-collector:///program.ts`, 'the modules are loaded from the program itself, as modules');
    }
  });

  test('the collector of the project: every module of server/ it reaches, each once, and none it has no use for', () => {
    const names = packedNames(buildCollector(SERVER));
    assert.equal(names[0], 'program.ts');
    assert.equal(new Set(names).size, names.length, names.join(' '));
    for (const name of ['collector', 'watcher', 'sessionState', 'turnBook', 'turnReport', 'limit', 'digest', 'redact', 'weather', 'zone', 'settings', 'args',
      // (what lets the agents of the computer take letters and be asked: the collector's part of it, and what Claude Code starts)
      'waiter', 'asker', 'letterbox', 'letterText', 'mailroom', 'letters', 'claudeHooks', 'files']) {
      assert.ok(names.includes(`${name}.ts`), `${name} is not packed: ${names.join(' ')}`);
    }
    for (const name of names) assert.ok(fs.existsSync(path.join(ROOT, 'server', name)), `${name} is no module of server/`);
    assert.ok(!names.includes('static.ts') && !names.includes('typescript.ts'), 'what only the local server and the relay use is not handed out');
  });

  test('a module that asks for what the packed program could not load is refused when the relay starts, by name', () => {
    const entry = (asked: string) => modules({ 'program.ts': "export const run = () => import('./part.ts');\n", 'part.ts': `export * from ${JSON.stringify(asked)};\n` });
    for (const asked of ['../relay/config.ts', './deeper/part.ts', './part', './part.js', 'left-pad', '@scope/package', '/etc/passwd']) {
      assert.throws(() => buildCollector(SERVER, { dir: entry(asked) }), error => {
        assert.ok((error as Error).message.includes('part.ts asks for') && (error as Error).message.includes(`"${asked}"`), (error as Error).message);
        return true;
      }, asked);
    }
    assert.throws(() => buildCollector(SERVER, { dir: entry('./missing.ts') }), /part\.ts asks for \.\/missing\.ts, and there is no missing\.ts beside it/);
    assert.throws(() => buildCollector(SERVER, { dir: modules({ 'other.ts': '' }) }), /the relay asks for \.\/program\.ts/);
    // what is named only when the program runs cannot be found beforehand: said, and not left to fail on somebody's computer
    assert.throws(() => buildCollector(SERVER, { dir: modules({ 'program.ts': "export const run = (name: string) => import(name);\n" }) }), /program\.ts asks for a module it names only when it runs: import\(name\)/);
    // what cannot be made into JavaScript by taking its types off (it would have to be rewritten) is said too
    assert.throws(() => buildCollector(SERVER, { dir: modules({ 'program.ts': "enum Colour { Red }\nexport const run = () => Colour.Red;\n" }) }), /program\.ts cannot be made into JavaScript/);
    // what Node itself has is fine, by either name
    for (const builtIn of ['fs', 'node:fs', 'node:child_process', 'path']) assert.doesNotThrow(() => buildCollector(SERVER, { dir: entry(builtIn) }), builtIn);
    // and a comment asks for nothing, whatever it mentions
    const commented = modules({ 'program.ts': "/**\n * (see import('../relay/config.ts') and import(name))\n */\n// import('left-pad')\nexport const run = () => {};\n" });
    assert.deepEqual(packedNames(buildCollector(SERVER, { dir: commented })), ['program.ts']);
  });
});
