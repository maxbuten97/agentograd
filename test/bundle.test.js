'use strict';

/**
 * relay/bundle.js: the collector packed into one file that the relay hands out.
 *
 * The packed program is really started here (`node - --help`, the program on standard input).
 * It is given a temporary home directory, so that even a faulty collector could not touch the
 * settings of whoever runs the tests; the real ~/.agentograd.json is checked all the same.
 */

const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');

const { buildCollector } = require('../relay/bundle');
const { ROOT, SETTINGS_NAME, REAL_SETTINGS, environment, snapshot } = require('../testkit/programs');

const SERVER = 'https://relay.example.test:8443';
const USAGE_FLAGS = ['--code', '--server', '--detail', '--forget', '--help'];

let sandbox;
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

const spawnOptions = home => ({ env: environment(home), encoding: 'utf8', timeout: 60000, windowsHide: true });

/** Starts the packed collector the way people do: the program on standard input, outside the project folder. */
function runPacked(source, args, home) {
  return spawnSync(process.execPath, ['-', ...args], { ...spawnOptions(home), input: source, cwd: path.join(sandbox, 'elsewhere') });
}

/** Starts collector.js of the project. */
function runOriginal(args, home) {
  return spawnSync(process.execPath, [path.join(ROOT, 'collector.js'), ...args], { ...spawnOptions(home), cwd: path.join(sandbox, 'elsewhere') });
}

const describeRun = result => `status ${result.status}, signal ${result.signal}, error ${result.error && result.error.message}\nstdout: ${result.stdout}\nstderr: ${result.stderr}`;

describe('buildCollector: the text', () => {
  test('is pure ASCII, although the sources are not', () => {
    const sources = ['collector', 'toolCatalog'].map(name => fs.readFileSync(path.join(ROOT, 'server', `${name}.js`), 'utf8'));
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
    const packed = buildCollector(SERVER);
    const defined = new Set([...packed.matchAll(/^"(\.\/[\w-]+)": function \(module, exports, require\) \{$/gm)].map(match => match[1]));
    const asked = new Set([...packed.matchAll(/\b(?:require|load)\((['"])(\.[^'"]*)\1\)/g)].map(match => match[2]));
    assert.ok(defined.size >= 5, `modules found in the bundle: ${[...defined].join(', ')}`);
    assert.ok(asked.has('./collector'));
    for (const name of asked) assert.ok(defined.has(name), `${name} is required but not packed`);
    const builtIn = new Set([...packed.matchAll(/\brequire\((['"])([^.'"][^'"]*)\1\)/g)].map(match => match[2]));
    for (const name of builtIn) assert.ok(require('node:module').isBuiltin(name), `${name} is not part of Node`);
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

  test('prints the same usage as collector.js of the project: nothing was lost in packing', () => {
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
  const packedNames = packed => [...packed.matchAll(/^"\.\/([\w-]+)": function \(module, exports, require\) \{$/gm)].map(match => match[1]);
  let folders = 0;

  /** A folder of modules of the test's own: name -> source. */
  function modules(files) {
    const dir = path.join(sandbox, `modules-${++folders}`);
    fs.mkdirSync(dir);
    for (const [name, source] of Object.entries(files)) fs.writeFileSync(path.join(dir, `${name}.js`), source);
    return dir;
  }

  test('nobody keeps a list: whatever the entry reaches is packed, and nothing else of its folder', () => {
    const dir = modules({
      program: "exports.run = (args, options) => { console.log(require('./first').name, require('node:path').sep.length, JSON.stringify(args), options.defaultServer); };",
      first: 'const second = require("./second");\nconst os = require(\'os\');\nexports.name = `first+${second.name}+${typeof os.homedir}`;',
      second: "exports.name = require( './third' ).name + '!';",
      third: "exports.name = 'third';",
      unused: "throw new Error('a module nobody asked for was loaded');",
    });
    const packed = buildCollector(SERVER, { dir });
    assert.deepEqual(packedNames(packed), ['program', 'first', 'second', 'third']);
    const result = runPacked(packed, ['--flag', 'значение'], freshHome());
    assert.equal(result.status, 0, describeRun(result));
    assert.equal(result.stdout.trim(), `first+third!+function 1 ["--flag","значение"] ${SERVER}`);
  });

  test('the collector of the project: every module of server/ it reaches, each once, and none it has no use for', () => {
    const names = packedNames(buildCollector(SERVER));
    assert.equal(names[0], 'program');
    assert.equal(new Set(names).size, names.length, names.join(' '));
    for (const name of ['collector', 'watcher', 'sessionState', 'turnBook', 'turnReport', 'limit', 'digest', 'redact', 'weather', 'zone', 'settings', 'args',
      // (what lets the agents of the computer take letters: the collector's part of it, and the waiter Claude Code starts)
      'waiter', 'letterbox', 'letterText', 'mailroom', 'letters', 'claudeHooks', 'files']) {
      assert.ok(names.includes(name), `${name} is not packed: ${names.join(' ')}`);
    }
    for (const name of names) assert.ok(fs.existsSync(path.join(ROOT, 'server', `${name}.js`)), `${name} is no module of server/`);
    assert.ok(!names.includes('static'), 'what only the local server uses is not handed out');
  });

  test('a module that asks for what the packed program could not load is refused when the relay starts, by name', () => {
    const entry = asked => modules({ program: "exports.run = () => require('./part');", part: `module.exports = require(${JSON.stringify(asked)});` });
    for (const asked of ['../relay/config', './deeper/part', './part.js', 'left-pad', '@scope/package', '/etc/passwd']) {
      assert.throws(() => buildCollector(SERVER, { dir: entry(asked) }), error => {
        assert.ok(error.message.includes('part.js asks for') && error.message.includes(`"${asked}"`), error.message);
        return true;
      }, asked);
    }
    assert.throws(() => buildCollector(SERVER, { dir: entry('./missing') }), /part\.js asks for \.\/missing, and there is no missing\.js beside it/);
    assert.throws(() => buildCollector(SERVER, { dir: modules({ other: '' }) }), /asks for \.\/program/);
    // what Node itself has is fine, by either name
    for (const builtIn of ['fs', 'node:fs', 'node:child_process', 'path']) assert.doesNotThrow(() => buildCollector(SERVER, { dir: entry(builtIn) }), builtIn);
  });
});
