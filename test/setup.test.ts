// Setting a computer up from the «Подключение» window of the town:
//   server/secrets.ts    the file of secrets of the project (.env), read and written
//   keeper/programs.ts   which environment a program of the keeper's finds itself in
//   server/setup.ts      what the page is told, and what it may change: the city of the weather, a
//                        bot of one's own, this computer's tie to its person in Telegram, what the
//                        collector sends
//
// The town is started for real, from a copy of the project (the program as it travels: no secrets,
// no data), in a home of its own: what it writes, it writes there. The weather service is played by
// a function loaded into it, Telegram by one loaded into the relay, and the keeper by the test
// itself, which holds the pipe a keeper is asked over. Nothing leaves this computer, and neither the
// settings nor the secrets of whoever runs the tests are touched: that is checked at the end.

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { readSecrets, writeSecret } from '../server/secrets.ts';
import { PROGRAMS, programsFor, environmentOf, leftOut } from '../keeper/programs.ts';
import { listen } from '../keeper/control.ts';
import { localAuthorization } from '../relay/local.ts';
import { pack, unpack } from '../keeper/pak.ts';
import { GEOCODING, FORECAST } from '../testkit/weather.ts';
import { ROOT, SETTINGS_NAME, REAL_SETTINGS, pause, freePort, environment, start, snapshot, removeFolder, botRelay } from '../testkit/programs.ts';

let sandbox: string;
let folders = 0;
let real: { settings: ReturnType<typeof snapshot>, secrets: ReturnType<typeof snapshot> };

before(() => {
  sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'agentograd-setup-'));
  real = { settings: snapshot(REAL_SETTINGS), secrets: snapshot(path.join(ROOT, '.env')) };
});

after(async () => {
  await removeFolder(sandbox);
  assert.deepEqual({ settings: snapshot(REAL_SETTINGS), secrets: snapshot(path.join(ROOT, '.env')) }, real, 'the settings or the secrets of whoever runs the tests were touched');
});

/** A folder of the test's own. */
function folder(name = 'folder') {
  const dir = path.join(sandbox, `${name}-${++folders}`);
  fs.mkdirSync(dir);
  return dir;
}

/** Waits until something has happened; fails when it has not in time. */
async function until(happened: () => unknown, what: string, ms = 15000) {
  for (const deadline = Date.now() + ms; !(await happened());) {
    assert.ok(Date.now() < deadline, `it did not happen in ${ms} ms: ${what}`);
    await pause(50);
  }
}

// ---------------------------------------------------------------------------------------------
// The file of secrets
// ---------------------------------------------------------------------------------------------

describe('server/secrets.ts: the file of secrets of the project', () => {
  const TOKEN = '4242:token-of-the-secrets-tests';

  test('no file: nothing is said; a file is read the way Node reads one', () => {
    const file = path.join(folder('secrets'), '.env');
    assert.deepEqual(readSecrets(file), {});
    fs.writeFileSync(file, ['# the secrets', 'PLAIN=one', 'export EXPORTED=two', 'QUOTED="three and four"', "SINGLE='five'", '  SPACED = six  ', '#COMMENTED=seven', 'EMPTY=', ''].join('\n'));
    assert.deepEqual(readSecrets(file), { PLAIN: 'one', EXPORTED: 'two', QUOTED: 'three and four', SINGLE: 'five', SPACED: 'six', EMPTY: '' });
  });

  test('a variable is set, set anew and taken out; the other lines stay as they are', () => {
    const file = path.join(folder('secrets'), '.env');
    writeSecret(file, 'TELEGRAM_BOT_TOKEN', TOKEN);
    assert.equal(fs.readFileSync(file, 'utf8'), `TELEGRAM_BOT_TOKEN=${TOKEN}\n`, 'the file is made when there was none');

    fs.writeFileSync(file, ['# of the person', 'PORT=4949', `export TELEGRAM_BOT_TOKEN = "1:an-older-token-of-the-bot"`, '', 'AGENTOGRAD_MAX_USERS=3', 'TELEGRAM_BOT_TOKEN=2:another-older-token', '', ''].join('\n'));
    writeSecret(file, 'TELEGRAM_BOT_TOKEN', TOKEN);
    assert.equal(fs.readFileSync(file, 'utf8'), ['# of the person', 'PORT=4949', '', 'AGENTOGRAD_MAX_USERS=3', `TELEGRAM_BOT_TOKEN=${TOKEN}`, ''].join('\n'), 'every line that set it is gone, and it is set once, at the end');
    assert.deepEqual(readSecrets(file), { PORT: '4949', AGENTOGRAD_MAX_USERS: '3', TELEGRAM_BOT_TOKEN: TOKEN });

    writeSecret(file, 'TELEGRAM_BOT_TOKEN', null);
    assert.equal(fs.readFileSync(file, 'utf8'), ['# of the person', 'PORT=4949', '', 'AGENTOGRAD_MAX_USERS=3', ''].join('\n'));
    writeSecret(file, 'TELEGRAM_BOT_TOKEN', null);
    assert.deepEqual(readSecrets(file), { PORT: '4949', AGENTOGRAD_MAX_USERS: '3' }, 'taken out twice: no harm');
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ['.env'], 'nothing is left beside the file');
  });

  test('a variable of another name that only begins the same, or that is commented out, is not the variable', () => {
    const file = path.join(folder('secrets'), '.env');
    const lines = ['TELEGRAM_BOT_TOKEN_OLD=1:kept-as-it-is-xxxxx', '#TELEGRAM_BOT_TOKEN=2:commented-out-xxxxx', 'MY_TELEGRAM_BOT_TOKEN=3:another-variable-xx'];
    fs.writeFileSync(file, `${lines.join('\n')}\n`);
    writeSecret(file, 'TELEGRAM_BOT_TOKEN', TOKEN);
    assert.deepEqual(fs.readFileSync(file, 'utf8').split('\n'), [...lines, `TELEGRAM_BOT_TOKEN=${TOKEN}`, '']);
    writeSecret(file, 'TELEGRAM_BOT_TOKEN', null);
    assert.deepEqual(fs.readFileSync(file, 'utf8').split('\n'), [...lines, '']);
  });

  test('a file that ends its lines the way Windows does keeps doing so; one that held nothing else is left empty', () => {
    const file = path.join(folder('secrets'), '.env');
    fs.writeFileSync(file, 'PORT=4949\r\nHOST=127.0.0.1\r\n');
    writeSecret(file, 'TELEGRAM_BOT_TOKEN', TOKEN);
    assert.equal(fs.readFileSync(file, 'utf8'), `PORT=4949\r\nHOST=127.0.0.1\r\nTELEGRAM_BOT_TOKEN=${TOKEN}\r\n`);
    fs.writeFileSync(file, `TELEGRAM_BOT_TOKEN=${TOKEN}`);
    writeSecret(file, 'TELEGRAM_BOT_TOKEN', null);
    assert.equal(fs.readFileSync(file, 'utf8'), '');
  });

  test('what a line of the file would read otherwise is not written: neither as a name nor as a value', () => {
    const file = path.join(folder('secrets'), '.env');
    fs.writeFileSync(file, 'PORT=4949\n');
    for (const name of ['', 'lower', 'WITH SPACE', 'A=B', '1ST', 'ЯЗЫК', 'A\nB']) assert.throws(() => writeSecret(file, name, 'x'), TypeError, JSON.stringify(name));
    for (const value of ['', 'two words', 'a\nINJECTED=1', 'a"b', "a'b", 'a#b', 'a=b', 'токен', '$HOME', 'a\\b']) assert.throws(() => writeSecret(file, 'TELEGRAM_BOT_TOKEN', value), TypeError, JSON.stringify(value));
    assert.equal(fs.readFileSync(file, 'utf8'), 'PORT=4949\n', 'and the file is as it was');
  });
});

// ---------------------------------------------------------------------------------------------
// The environment of a program of the keeper's
// ---------------------------------------------------------------------------------------------

describe('keeper/programs.ts: the environment a program of the keeper\'s finds itself in', () => {
  test('the Telegram side is not handed the port and the host of the town: it takes its own from its file of secrets', () => {
    const root = folder('root');
    const env = { PORT: '4747', Host: 'town.example', Path: 'C:\\Windows', TELEGRAM_BOT_TOKEN: '1:from-the-environment', OTHER: 'kept' };
    assert.deepEqual(environmentOf('server', { env, root }), env, 'the town: the environment as it is');
    assert.deepEqual(environmentOf('collector', { env, root }), env);
    assert.deepEqual(environmentOf('tunnel', { env, root }), { Path: 'C:\\Windows', TELEGRAM_BOT_TOKEN: '1:from-the-environment', OTHER: 'kept' }, 'no file of secrets: nothing is added');

    fs.writeFileSync(path.join(root, '.env'), 'PORT=4949\nTELEGRAM_BOT_TOKEN=2:from-the-file-of-secrets\nPUBLIC_URL=https://relay.example\n');
    assert.deepEqual(environmentOf('tunnel', { env, root }), { PORT: '4949', PUBLIC_URL: 'https://relay.example', Path: 'C:\\Windows', TELEGRAM_BOT_TOKEN: '1:from-the-environment', OTHER: 'kept' },
      'its port is the one its file names; what the environment says besides comes before what the file says');
    assert.deepEqual(environmentOf('server', { env, root }), env, 'the file is the Telegram side\'s alone');
    // (what the keeper hands a program when it starts it is the same: the names it leaves out go with the program)
    assert.deepEqual(programsFor([], { root, node: 'node' }).map(program => [program.name, program.without]), [['server', undefined], ['tunnel', ['PORT', 'HOST']], ['collector', undefined]]);
    assert.deepEqual(PROGRAMS.tunnel.without, ['PORT', 'HOST']);
  });

  test('a name is left out in whichever case it was written (Windows takes them for one)', () => {
    assert.deepEqual(leftOut({ port: '1', Port: '2', PORT: '3', PORTAL: '4', host: '5' }, ['PORT', 'HOST']), { PORTAL: '4' });
    const env = { PORT: '1' };
    assert.equal(leftOut(env, []), env, 'nothing to leave out: the environment itself');
  });
});

// ---------------------------------------------------------------------------------------------
// The town, set up from its page
// ---------------------------------------------------------------------------------------------

/** How the letters to the agents stand where nobody has turned them on (server/letters.ts). */
const NO_LETTERS = { wanted: false, on: false, trouble: null, ownWord: false };

/** The token of a bot of the tests' own: Telegram knows none like it, and nobody is asked. */
const TOKEN = '4242:token-of-the-setup-tests';

/**
 * The weather service as the town of these tests finds it, loaded into the town before it starts:
 * it knows Berlin (by either name), never answers about «Молчащий», and knows no other city. What
 * the town asks of this computer itself (the relay, when there is one) goes where it is sent; who
 * else it asks for anything is refused, and said.
 */
const WEATHER_STAGE = `
  const real = globalThis.fetch;
  const answer = body => ({ ok: true, status: 200, json: async () => body });
  globalThis.fetch = async (url, options) => {
    const { hostname, searchParams } = new URL(String(url));
    if (hostname === '127.0.0.1' || hostname === 'localhost') return real(url, options);
    if (hostname === 'geocoding-api.open-meteo.com') {
      const name = searchParams.get('name');
      if (name === 'Молчащий') throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
      return answer(name === 'Берлин' || name === 'Berlin' ? ${JSON.stringify(GEOCODING)} : { generationtime_ms: 0.1 });
    }
    if (hostname === 'api.open-meteo.com') return answer(${JSON.stringify(FORECAST)});
    if (hostname === 'ipwho.is') throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
    console.error('ASKED OUTSIDE: ' + hostname);
    throw new Error('the town asked ' + hostname + ' for something');
  };
`;

/**
 * A town of the test's own: a copy of the project, a home, a port, and a folder a keeper would be
 * asked in. What stands in for that keeper is the test: `keeper.asked` are the questions that came.
 * @param how.zone the time zone of the clock of the computer (UTC: a clock in no place)
 * @param how.secrets what the file of secrets of the copy holds to begin with
 * @param how.kept whether a keeper answers (one that keeps the three programs, each running)
 * @param how.env what else the town finds in its environment
 */
async function ownTown({ zone = 'UTC', secrets = null, kept = true, env: more = {} }: {
  zone?: string;
  secrets?: string|null;
  kept?: boolean;
  env?: object;
} = {}) {
  const project = folder('project');
  unpack(pack(ROOT), project);
  const home = folder('home');
  const state = folder('keeper');
  const port = await freePort();
  const secretsFile = path.join(project, '.env');
  if (secrets !== null) fs.writeFileSync(secretsFile, secrets);
  const stage = path.join(folder('stage'), 'weather.ts');
  fs.writeFileSync(stage, WEATHER_STAGE);

  /** (`busy`: while it is set, the stand-in keeper takes its time over starting programs anew: until it is settled) */
  const keeper = { asked: [] as string[], states: { server: 'running', tunnel: 'refused', collector: 'refused' } as Record<string, string>, pipe: null as Awaited<ReturnType<typeof listen>> | null, busy: null as Promise<unknown> | null };
  if (kept) {
    // (the stand-in keeper answers as the real one does, but says only a name and a state of each program)
    type Standing = { name: string, state: string };
    keeper.pipe = await listen<{ status: { pid: number, programs: Standing[] }, restart: { restarted: string[], programs: Standing[] } }>(state, async (question, said) => {
      keeper.asked.push(question === 'restart' ? `restart ${(said.programs as string[]).join(' ')}` : question);
      if (question === 'restart' && keeper.busy) await keeper.busy;
      const programs = Object.entries(keeper.states).map(([name, itsState]) => ({ name, state: itsState }));
      return question === 'restart' ? { restarted: (said.programs as string[]).filter(name => name in keeper.states), programs } : { pid: 1, programs };
    });
  }

  const env = environment(home, { TZ: zone, PORT: String(port), AGENTOGRAD_KEEPER_DIR: state, AGENTOGRAD_PROJECTS_DIR: folder('projects'), ...more });
  // (it is the copy that runs: the file of secrets it reads and writes is the copy's)
  const town = start(['--require', stage, path.join(project, 'server.ts')], env);
  const base = `http://127.0.0.1:${port}`;
  if (!(await town.saw(/Агентоград: http:\/\/localhost:\d+/))) {
    await town.end();
    assert.fail(`the town did not start:\n${town.printed()}`);
  }
  const origin = `http://127.0.0.1:${port}`;
  const get = async (pathname: string) => {
    const response = await fetch(`${base}${pathname}`, { signal: AbortSignal.timeout(20000) });
    return { status: response.status, body: await response.json() };
  };
  /** What the page is told now. */
  const told = async () => (await get('/api/setup')).body;
  /** A request as the page of the town sends it, or with what is said in `headers` instead. */
  const post = async (pathname: string, body: unknown, headers: Record<string, string | null> = {}) => {
    const key = headers.key === undefined ? (await told()).key : headers.key;
    const sent: Record<string, string | null> = { 'content-type': 'application/json', origin, 'sec-fetch-site': 'same-origin', 'x-agentograd-setup': key, ...headers };
    delete sent.key;
    for (const [name, value] of Object.entries(sent)) if (value === null) delete sent[name];
    const response = await fetch(`${base}${pathname}`, { method: 'POST', headers: sent as Record<string, string>, body: typeof body === 'string' ? body : JSON.stringify(body), signal: AbortSignal.timeout(30000) });
    return { status: response.status, body: await response.json() };
  };
  const settingsFile = path.join(home, SETTINGS_NAME);
  return {
    project, home, port, base, env, keeper, town, get, told, post, secretsFile,
    /** what the town has saved (nothing: there is no file) */
    saved() {
      // (Windows refuses a file for a moment while the town is replacing it: then it is looked at again)
      for (let attempt = 1; ; attempt++) {
        try {
          return fs.existsSync(settingsFile) ? JSON.parse(fs.readFileSync(settingsFile, 'utf8')) : null;
        } catch (err) {
          if (!['EPERM', 'EBUSY', 'EACCES'].includes((err as NodeJS.ErrnoException).code!) || attempt >= 50) throw err;
        }
      }
    },
    secrets: () => (fs.existsSync(secretsFile) ? fs.readFileSync(secretsFile, 'utf8') : null),
    async end() {
      await town.end();
      if (keeper.pipe) await new Promise(resolve => keeper.pipe!.close(resolve));
    },
  };
}

describe('server/setup.ts: what the page of the town is told, and who may change anything', () => {
  let it: Awaited<ReturnType<typeof ownTown>>;
  before(async () => {
    it = await ownTown({ kept: false });
  });
  after(() => it && it.end());

  test('a computer nothing was set up on: no weather to find by a clock in no place, no bot, no keeper; and a key for the page', async () => {
    const { status, body } = await it.get('/api/setup');
    assert.equal(status, 200);
    assert.match(body.key, /^[\w-]{24}$/);
    assert.deepEqual({ ...body, key: null }, {
      key: null,
      trouble: null,
      weather: { mode: 'none', city: null, place: null, by: null, known: false },
      telegram: { token: 'none', trouble: null, bot: null, address: null, link: null, computer: null },
      sending: { detail: 'names', digest: false, showCity: false, letters: NO_LETTERS, questions: false },
      programs: null,
    });
    assert.equal((await it.told()).key, body.key, 'the key is the same for as long as the town runs');
    assert.deepEqual([it.saved(), it.secrets()], [null, null], 'asking writes nothing');
  });

  test('a request that changes something is taken from the page of this town alone', async () => {
    const good = { city: 'Берлин' };
    const refused = [
      ['no key', { key: null, 'x-agentograd-setup': null }, 403],
      ['a wrong key', { key: 'x'.repeat(24) }, 403],
      ['a key of another length', { key: 'short' }, 403],
      ['from the page of another site', { origin: 'https://evil.example' }, 403],
      ['from another port of this computer', { origin: 'http://127.0.0.1:1' }, 403],
      ['from this address by another name', { origin: `http://localhost:${it.port}` }, 403],
      ['a request the browser calls cross-site', { 'sec-fetch-site': 'cross-site' }, 403],
      ['a request the browser calls same-site', { 'sec-fetch-site': 'same-site' }, 403],
      ['a form, not JSON', { 'content-type': 'application/x-www-form-urlencoded' }, 415],
      ['plain text', { 'content-type': 'text/plain' }, 415],
      ['something that only begins like JSON', { 'content-type': 'application/jsonp' }, 415],
      ['no content type at all', { 'content-type': null }, 415],
    ] as Array<[string, Record<string, string | null>, number]>;
    for (const [what, headers, status] of refused) {
      const answer = await it.post('/api/setup/city', good, headers);
      assert.equal(answer.status, status, what);
      assert.deepEqual(Object.keys(answer.body), ['error'], what);
    }
    assert.deepEqual([it.saved(), it.secrets()], [null, null], 'none of them changed anything');
    assert.deepEqual((await it.told()).weather.mode, 'none');

    // what is asked the wrong way, or is not there
    assert.equal((await it.get('/api/setup/city')).status, 405);
    assert.equal((await it.post('/api/setup', {})).status, 405);
    assert.equal((await it.post('/api/setup/nothing', {})).status, 404);
    assert.equal((await it.post('/api/setup/city/', good)).status, 404);
    assert.equal((await it.post('/api/setup/city', '{"city": ')).status, 400, 'no JSON');
    assert.equal((await it.post('/api/setup/city', { city: 'x'.repeat(5000) })).status, 413, 'more than a page of the town sends');
    // (the town answers nobody who calls it by a name that is not this computer's: a page of another
    // site that was given this computer's address under its own name)
    const calledAs = (host: string) => new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: it.port, path: '/api/setup', headers: { host } }, response => {
        response.resume();
        resolve(response.statusCode);
      }).on('error', reject);
    });
    assert.deepEqual([await calledAs(`127.0.0.1:${it.port}`), await calledAs(`localhost:${it.port}`), await calledAs('evil.example'), await calledAs(`evil.example:${it.port}`)], [200, 200, 403, 403]);
    assert.deepEqual([it.saved(), it.secrets()], [null, null]);

    // without the browser's own words about where it comes from (a program of this computer), the key and JSON are enough
    const plain = await it.post('/api/setup/sending', { detail: 'none' }, { origin: null, 'sec-fetch-site': null });
    assert.equal(plain.status, 200);
    assert.deepEqual(it.saved(), { detail: 'none' });
    // (and a content type that says more than "JSON" is JSON still)
    assert.equal((await it.post('/api/setup/sending', { detail: 'names' }, { 'content-type': 'application/json; charset=utf-8' })).status, 200);
  });

  test('the town asked nobody but the weather service it was given', () => {
    assert.doesNotMatch(it.town.printed(), /ASKED OUTSIDE/);
  });
});

describe('server/setup.ts: the city of the weather', () => {
  let it: Awaited<ReturnType<typeof ownTown>>;
  before(async () => {
    it = await ownTown();
  });
  after(() => it && it.end());

  const weatherOnPage = async () => (await it.get('/api/state')).body;

  test('a city that is named and found is the town\'s from then on: at once on the page, saved, and taken up by the collector', async () => {
    const answer = await it.post('/api/setup/city', { city: '  Берлин ' });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.equal(answer.body.said, 'Город городка: Берлин, Германия.');
    await until(async () => (await it.told()).weather.known, 'the weather of the city is known');
    assert.deepEqual((await it.told()).weather, { mode: 'named', city: 'Берлин', place: 'Берлин, Германия', by: 'city', known: true });
    const page = await weatherOnPage();
    assert.deepEqual([page.place, page.weather.tempC, page.weather.sky], ['Берлин', 5, 'rain'], 'the page of the town has it without a new start');
    assert.deepEqual(it.saved(), { city: 'Берлин', place: { name: 'Берлин, Германия', latitude: 52.52, longitude: 13.41, for: 'city:Берлин', by: 'city' } });
    assert.deepEqual(it.keeper.asked.filter(question => question !== 'status'), ['restart collector'], 'the collector is started anew: it sends the weather to Telegram');
  });

  test('a city the weather service does not know, or cannot be asked about, changes nothing: the town keeps its weather', async () => {
    const before = it.saved();
    it.keeper.asked.length = 0;
    const unknown = await it.post('/api/setup/city', { city: 'Нетакогограда' });
    assert.deepEqual([unknown.status, unknown.body], [400, { error: 'Город «Нетакогограда» не найден на open-meteo.com. Проверьте название или уточните страну: «Город, Страна».' }]);
    const silent = await it.post('/api/setup/city', { city: 'Молчащий' });
    assert.deepEqual([silent.status, silent.body], [400, { error: 'Служба погоды open-meteo.com сейчас не отвечает, поэтому город проверить не удалось. Попробуйте чуть позже.' }]);
    // a Berlin that is not in the country named
    assert.equal((await it.post('/api/setup/city', { city: 'Берлин, Франция' })).status, 400);

    assert.deepEqual(it.saved(), before);
    await until(async () => (await it.told()).weather.known, 'the weather of the city it had is known again');
    assert.deepEqual((await it.told()).weather, { mode: 'named', city: 'Берлин', place: 'Берлин, Германия', by: 'city', known: true });
    assert.equal((await weatherOnPage()).place, 'Берлин');
    assert.deepEqual(it.keeper.asked.filter(question => question !== 'status'), [], 'and no program is started anew for it');
  });

  test('what is no name of a city is not looked up at all', async () => {
    const before = it.saved();
    for (const body of [{}, { city: '' }, { city: '   ' }, { city: 7 }, { city: null }, { city: ['Берлин'] }, { city: '--no-city' }, { city: '-x' }, { city: 'x'.repeat(81) }, { city: 'Бер\nлин' }, { auto: 'yes' }, { off: 1 }]) {
      const answer = await it.post('/api/setup/city', body);
      assert.deepEqual([answer.status, answer.body], [400, { error: 'Назовите город: например «Казань» или «Берлин, США».' }], JSON.stringify(body));
    }
    assert.deepEqual(it.saved(), before);
    assert.equal((await it.told()).weather.city, 'Берлин');
  });

  test('another Berlin, named with its country; and no weather at all', async () => {
    it.keeper.asked.length = 0;
    const american = await it.post('/api/setup/city', { city: 'Берлин, США' });
    assert.equal(american.body.said, 'Город городка: Берлин, Нью-Гэмпшир, США.');
    assert.deepEqual([it.saved().city, it.saved().place.for], ['Берлин, США', 'city:Берлин, США']);

    const off = await it.post('/api/setup/city', { off: true });
    assert.deepEqual([off.status, off.body.said], [200, 'Погода выключена: ничего и ни у кого не запрашивается.']);
    assert.deepEqual(off.body.weather, { mode: 'off', city: null, place: null, by: null, known: false });
    assert.deepEqual(it.saved(), { city: false });
    const page = await weatherOnPage();
    assert.deepEqual([page.weather, page.place], [null, null]);
    assert.deepEqual(it.keeper.asked.filter(question => question !== 'status'), ['restart collector', 'restart collector']);
  });

  test('"find it yourself", on a computer whose clock is set to no place: said, and all is as it was', async () => {
    const auto = await it.post('/api/setup/city', { auto: true });
    assert.deepEqual([auto.status, auto.body], [400, { error: 'По часовому поясу этого компьютера город не определить: назовите его сами.' }]);
    assert.deepEqual(it.saved(), { city: false });
    // (the word the command line has for it is the same thing)
    assert.equal((await it.post('/api/setup/city', { city: 'авто' })).status, 400);
    await it.post('/api/setup/city', { city: 'Берлин' });
    assert.equal((await it.post('/api/setup/city', { auto: true })).status, 400);
    assert.equal((await it.told()).weather.city, 'Берлин', 'a city that was named stays named');
  });

  test('the town asked nobody but the weather service it was given', () => {
    assert.doesNotMatch(it.town.printed(), /ASKED OUTSIDE/);
  });
});

describe('server/setup.ts: the city, on a computer whose clock is in the zone of a place', () => {
  let it: Awaited<ReturnType<typeof ownTown>>;
  before(async () => {
    it = await ownTown({ zone: 'Europe/Berlin' });
  });
  after(() => it && it.end());

  test('left to itself the town finds its place; a city that is named replaces it; "find it yourself" finds it anew', async () => {
    await until(async () => (await it.told()).weather.known, 'the weather of the place is known');
    assert.deepEqual((await it.told()).weather, { mode: 'auto', city: null, place: 'Берлин, Германия', by: 'zone', known: true });

    const named = await it.post('/api/setup/city', { city: 'Берлин, США' });
    assert.equal(named.status, 200, JSON.stringify(named.body));
    assert.deepEqual([named.body.weather.mode, named.body.weather.city, named.body.weather.place], ['named', 'Берлин, США', 'Берлин, Нью-Гэмпшир, США']);

    const auto = await it.post('/api/setup/city', { auto: true });
    assert.deepEqual([auto.status, auto.body.said], [200, 'Город определяется сам: по интернет-адресу компьютера, а за VPN — по часовому поясу.']);
    await until(async () => (await it.told()).weather.known, 'the weather of the place is known again');
    assert.deepEqual((await it.told()).weather, { mode: 'auto', city: null, place: 'Берлин, Германия', by: 'zone', known: true });
    assert.equal(it.saved().city, undefined, 'no city is named any more');
    assert.equal(it.saved().place.for, 'zone:Europe/Berlin');
  });
});

describe('server/setup.ts: a bot of one\'s own', () => {
  let it: Awaited<ReturnType<typeof ownTown>>;
  before(async () => {
    it = await ownTown({ secrets: '# of the person\nAGENTOGRAD_MAX_USERS=3\n' });
  });
  after(() => it && it.end());

  test('what is no token is not written anywhere', async () => {
    for (const token of [undefined, '', 'token', '123456', ':abcdefghijkl', '12345:short', '12345:with space in it', `${TOKEN}\nPORT=1`, 42, ['x'], { token: TOKEN }]) {
      const answer = await it.post('/api/setup/telegram', { token });
      assert.deepEqual([answer.status, answer.body], [400, { error: 'Это не похоже на токен бота. Он выглядит так: 123456789:AAE… — скопируйте его целиком из сообщения @BotFather.' }], JSON.stringify(token));
    }
    assert.equal(it.secrets(), '# of the person\nAGENTOGRAD_MAX_USERS=3\n');
    assert.deepEqual(it.keeper.asked.filter(question => question !== 'status'), []);
  });

  test('a token goes into the file of secrets, beside what is there, and the Telegram side is started anew; the page is never told the token', async () => {
    const answer = await it.post('/api/setup/telegram', { token: `  ${TOKEN}  ` });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.equal(answer.body.said, 'Токен сохранён в файле .env. Запускаю бота: это занимает несколько секунд.');
    assert.equal(it.secrets(), `# of the person\nAGENTOGRAD_MAX_USERS=3\nTELEGRAM_BOT_TOKEN=${TOKEN}\n`);
    assert.deepEqual(it.keeper.asked.filter(question => question !== 'status'), ['restart tunnel']);
    // (no relay runs here: how the bot stands is not known, and there is no link to it)
    assert.deepEqual(answer.body.telegram, { token: 'file', trouble: null, bot: null, address: null, link: null, computer: null });
    assert.deepEqual(answer.body.programs, { server: 'running', tunnel: 'refused', collector: 'refused' });
    for (const said of [JSON.stringify(answer.body), JSON.stringify(await it.told()), it.town.printed()]) {
      assert.equal(said.includes('token-of-the-setup-tests'), false, 'the token is told to nobody');
    }
    assert.equal(it.saved(), null, 'and it is no setting of the town\'s own');
  });

  test('taken away again: the line is gone, the rest of the file stays, and the Telegram side is started anew to find that out', async () => {
    it.keeper.asked.length = 0;
    const answer = await it.post('/api/setup/telegram', { token: null });
    assert.deepEqual([answer.status, answer.body.said], [200, 'Telegram отключён: токен бота убран из файла .env.']);
    assert.equal(it.secrets(), '# of the person\nAGENTOGRAD_MAX_USERS=3\n');
    assert.equal(answer.body.telegram.token, 'none');
    assert.deepEqual(it.keeper.asked.filter(question => question !== 'status'), ['restart tunnel']);
  });

  test('a file of secrets whose token is no token, or that says something a relay cannot run with: said as the relay would say it', async () => {
    fs.writeFileSync(it.secretsFile, 'TELEGRAM_BOT_TOKEN=not-a-token\n');
    assert.deepEqual([(await it.told()).telegram.token, (await it.told()).telegram.trouble], ['file', 'Нужен токен бота: переменная окружения TELEGRAM_BOT_TOKEN (его выдаёт @BotFather). Для отладки без Telegram есть ключ --dev.']);
    fs.writeFileSync(it.secretsFile, `TELEGRAM_BOT_TOKEN=${TOKEN}\nPUBLIC_URL=no address at all\n`);
    assert.match((await it.told()).telegram.trouble, /^PUBLIC_URL должен быть адресом/);
    fs.writeFileSync(it.secretsFile, '# of the person\nAGENTOGRAD_MAX_USERS=3\n');
    assert.equal((await it.told()).telegram.trouble, null);
  });
});

describe('server/setup.ts: where there is no keeper, or one that keeps other programs', () => {
  test('no keeper: what was asked is done, and the person is told when it will take effect', async t => {
    const it = await ownTown({ kept: false });
    t.after(() => it.end());
    const answer = await it.post('/api/setup/telegram', { token: TOKEN });
    assert.equal(answer.body.said, 'Токен сохранён в файле .env. Запускаю бота: это занимает несколько секунд. Смотритель сейчас не запущен: изменение вступит в силу, когда он будет запущен (ярлык «Агентоград» или node keeper.ts start).');
    assert.equal(it.secrets(), `TELEGRAM_BOT_TOKEN=${TOKEN}\n`);
    assert.equal(answer.body.programs, null);
    // (the city is the town's own: it needs nobody to take it up)
    assert.equal((await it.post('/api/setup/city', { city: 'Берлин' })).body.said, 'Город городка: Берлин, Германия.');
  });

  test('a keeper that was told to keep the town alone: said, with what to do', async t => {
    const it = await ownTown();
    t.after(() => it.end());
    it.keeper.states = { server: 'running' };
    const answer = await it.post('/api/setup/telegram', { token: TOKEN });
    assert.equal(answer.body.said, 'Токен сохранён в файле .env. Запускаю бота: это занимает несколько секунд. Смотритель запущен без этой программы: остановите его и запустите заново (node keeper.ts stop, затем start).');
    assert.deepEqual(answer.body.programs, { server: 'running' });
  });

  test('a settings file that cannot be read: said to the page as it is, and nothing is changed by going past it', async t => {
    const it = await ownTown();
    t.after(() => it.end());
    const file = path.join(it.home, SETTINGS_NAME);
    fs.writeFileSync(file, '{ "city": "Бер');
    const told = await it.told();
    assert.match(told.trouble, /^Файл настроек .+\.agentograd\.json повреждён\./);
    assert.deepEqual(told.sending, { detail: 'names', digest: false, showCity: false, letters: NO_LETTERS, questions: false }, 'what cannot be read is taken for nothing saved');
    for (const [pathname, body] of [['/api/setup/city', { city: 'Берлин' }], ['/api/setup/city', { off: true }], ['/api/setup/sending', { detail: 'full' }], ['/api/setup/telegram', { token: TOKEN }], ['/api/setup/computer', { untie: true }]] as Array<[string, object]>) {
      const answer = await it.post(pathname, body);
      assert.deepEqual([answer.status, answer.body], [409, { error: told.trouble }], pathname);
    }
    assert.deepEqual([fs.readFileSync(file, 'utf8'), it.secrets()], ['{ "city": "Бер', null], 'the file is as it was, and so are the secrets');
    assert.deepEqual(it.keeper.asked.filter(question => question !== 'status'), [], 'and no program was started anew');
    // put right (here: removed), the town is set up as usual
    fs.rmSync(file);
    assert.equal((await it.told()).trouble, null);
    assert.equal((await it.post('/api/setup/city', { city: 'Берлин' })).status, 200);
  });

  test('one change at a time: while one is being applied, another is refused, and changes nothing; afterwards the next is taken', async t => {
    const it = await ownTown();
    t.after(() => it.end());
    let done;
    it.keeper.busy = new Promise(resolve => { done = resolve; });
    // (the first waits for the keeper to start the collector anew)
    const first = it.post('/api/setup/sending', { detail: 'none' });
    await until(() => it.keeper.asked.includes('restart collector'), 'the first change has reached the keeper');
    const second = await it.post('/api/setup/sending', { detail: 'full' });
    assert.deepEqual([second.status, second.body], [400, { error: 'Предыдущее изменение ещё применяется: подождите несколько секунд.' }]);
    const other = await it.post('/api/setup/telegram', { token: TOKEN });
    assert.equal(other.status, 400);
    assert.deepEqual([it.saved().detail, it.secrets()], ['none', null], 'neither of the refused ones did anything');
    // (asking how things stand is no change: it is answered meanwhile)
    assert.equal((await it.told()).sending.detail, 'none');
    done!();
    it.keeper.busy = null;
    assert.deepEqual([(await first).status, (await first).body.said], [200, 'Сохранено.']);
    const third = await it.post('/api/setup/sending', { detail: 'full' });
    assert.deepEqual([third.status, it.saved().detail], [200, 'full']);
    // a change that fails lets the next one in as well
    assert.equal((await it.post('/api/setup/sending', { detail: 'nonsense' })).status, 400);
    assert.equal((await it.post('/api/setup/sending', { detail: 'names' })).status, 200);
  });

  test('a token that the environment of the town names is not the window\'s to change', async t => {
    const it = await ownTown({ env: { TELEGRAM_BOT_TOKEN: '7:token-from-the-environment' } });
    t.after(() => it.end());
    assert.equal((await it.told()).telegram.token, 'environment');
    for (const token of [TOKEN, null]) {
      const answer = await it.post('/api/setup/telegram', { token });
      assert.deepEqual([answer.status, answer.body], [400, { error: 'Токен бота задан переменной окружения TELEGRAM_BOT_TOKEN: отсюда его не изменить.' }]);
    }
    assert.equal(it.secrets(), null);
  });
});

describe('server/setup.ts: this computer in Telegram (the relay runs for real; Telegram is played by a function)', () => {
  let relay: Awaited<ReturnType<typeof botRelay>>;
  let it: Awaited<ReturnType<typeof ownTown>>;
  const anna = { id: 5005, first_name: 'Анна', username: 'anna_k' };

  before(async () => {
    relay = await botRelay(sandbox);
    // the file of secrets of the town's copy names the bot of that relay, and the port the relay listens on
    it = await ownTown({ secrets: `TELEGRAM_BOT_TOKEN=${relay.token}\nPORT=${new URL(relay.base).port}\n` });
  });
  after(async () => {
    if (it) await it.end();
    if (relay) await relay.end();
  });

  const noSecrets = (said: unknown) => {
    for (const secret of [relay.token.split(':')[1], 'ag1.']) assert.equal(JSON.stringify(said).includes(secret), false, `the page was told a secret: ${secret}`);
  };

  /**
   * Somebody presses Start by a link the town offered, and the town ties the computer to them: all of
   * it, to the last thing it does (asking the keeper to start the collector anew). A test that goes
   * on before that would find that asking among its own.
   */
  async function tiedBy(link: string, person: { id: number; first_name: string; username: string; } | { id: number; first_name: string; }) {
    it.keeper.asked.length = 0;
    relay.write(`/start ${new URL(link).searchParams.get('start')}`, person);
    await until(() => it.saved() && it.saved().code, 'the collector was given a code');
    await until(() => it.keeper.asked.includes('restart collector'), 'the collector was started anew');
  }

  test('with a bot that runs, the page is told how it stands and is given the link that ties the computer to its person', async () => {
    const { telegram } = await it.told();
    assert.deepEqual({ ...telegram, link: null }, { token: 'file', trouble: null, bot: { state: 'polling', username: 'kit_bot' }, address: null, link: null, computer: null });
    assert.match(telegram.link, /^https:\/\/t\.me\/kit_bot\?start=[\w-]{24}$/);
    noSecrets(await it.told());
  });

  test('somebody presses Start by the link: the collector of this computer gets their code and is started anew, whether or not the window is open', async () => {
    const { link } = (await it.told()).telegram;
    // (nobody asks the town anything meanwhile: it ties the computer on a timer of its own)
    await tiedBy(link, anna);
    const saved = it.saved();
    assert.deepEqual({ ...saved, code: null }, { code: null, server: `http://localhost:${new URL(relay.base).port}`, person: { name: 'Анна', username: 'anna_k' } });
    assert.match(saved.code, /^ag1\./);

    const { telegram } = await it.told();
    assert.deepEqual(telegram.computer, { where: 'here', person: { name: 'Анна', username: 'anna_k' }, online: false });
    assert.equal(telegram.link, null, 'a computer that is tied is offered no link');
    noSecrets(await it.told());
    // (what the town prints reaches this test in its own time: not in step with what the town asks of the keeper)
    await until(() => /Подключение: этот компьютер привязан в Telegram к @anna_k\. Запускаю сборщик\./.test(it.town.printed()), 'the town said whom it tied the computer to');
    assert.equal(it.town.printed().includes(saved.code), false, 'the code is not printed either');

    // the code is that person's: a collector that reports by it is seen by the relay as their computer
    const report = await fetch(`${relay.base}/api/collector/push`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${saved.code}` },
      body: JSON.stringify({ machine: 'pc-of-the-test', sentAt: Date.now(), agents: [], day: null }),
    });
    assert.equal(report.status, 200);
    assert.equal((await it.told()).telegram.computer.online, true);
  });

  test('while the computer is tied, somebody else who presses Start by an older link changes nothing', async () => {
    const before = it.saved();
    relay.write('/start whatever-word-it-was', { id: 6006, first_name: 'Чужой' });
    await pause(4000);
    assert.deepEqual(it.saved(), before);
  });

  test('what the collector sends: saved as its own settings are, and the collector is started anew', async () => {
    it.keeper.asked.length = 0;
    const answer = await it.post('/api/setup/sending', { detail: 'full', digest: true, showCity: true });
    assert.deepEqual([answer.status, answer.body.said, answer.body.sending], [200, 'Сохранено.', { detail: 'full', digest: true, showCity: true, letters: NO_LETTERS, questions: false }]);
    assert.deepEqual([it.saved().detail, it.saved().digest, it.saved().showCity], ['full', true, true]);
    const off = await it.post('/api/setup/sending', { digest: false });
    assert.deepEqual(off.body.sending, { detail: 'full', digest: false, showCity: true, letters: NO_LETTERS, questions: false });
    assert.equal('digest' in it.saved(), false, 'what is off is not kept in the file at all');
    assert.deepEqual(it.keeper.asked.filter(question => question !== 'status'), ['restart collector', 'restart collector']);
    for (const body of [{}, { detail: 'everything' }, { digest: 'yes' }, { showCity: 1 }, { detail: null }]) {
      assert.equal((await it.post('/api/setup/sending', body)).status, 400, JSON.stringify(body));
    }
    assert.deepEqual([it.saved().detail, it.saved().showCity], ['full', true]);
    assert.ok(it.saved().code, 'the tie is as it was');
  });

  test('letters to the agents: on, the hooks are in the settings of Claude Code and the box is open; off, neither; what cannot be done is said', async () => {
    const claudeSettings = path.join(it.home, '.claude', 'settings.json');
    const boxIsOpen = () => fs.existsSync(path.join(it.home, '.agentograd', 'letters', 'open'));
    // (somebody's own settings of Claude Code: they are to come through this as they are)
    fs.mkdirSync(path.dirname(claudeSettings), { recursive: true });
    fs.writeFileSync(claudeSettings, JSON.stringify({ model: 'fable' }));
    it.keeper.asked.length = 0;

    const on = await it.post('/api/setup/sending', { letters: true });
    assert.deepEqual([on.status, on.body.said], [200, 'Сообщения агентам включены. Сессия Claude Code, открытая раньше, начнёт принимать их, когда закончит очередной ход; если не начнёт — откройте её заново.']);
    assert.deepEqual(on.body.sending.letters, { wanted: true, on: true, trouble: null, ownWord: false }, 'letters are on; that they are the person\'s own word is another switch, and theirs to press');
    assert.equal(it.saved().letters, true);
    const settings = JSON.parse(fs.readFileSync(claudeSettings, 'utf8'));
    assert.deepEqual([settings.model, Object.keys(settings.hooks)], ['fable', ['SessionStart', 'Stop']]);
    const hook = settings.hooks.Stop[0].hooks[0];
    // the hook starts the collector of this very copy as a waiter, by the node that runs the town
    // (by whichever shell: to bash the paths of Windows are written with the other slash)
    const command = hook.command.replace(/\//g, path.sep);
    assert.ok(hook.asyncRewake === true && command.includes(path.join(it.project, 'collector.ts')) && command.includes(process.execPath) && command.includes('wait-for-letters'), hook.command);
    assert.equal(boxIsOpen(), true);
    assert.deepEqual(it.keeper.asked.filter(question => question !== 'status'), ['restart collector'], 'the collector is started anew to bring the letters');
    noSecrets(await it.told());

    const off = await it.post('/api/setup/sending', { letters: false });
    assert.deepEqual([off.status, off.body.said, off.body.sending.letters], [200, 'Сообщения агентам выключены.', NO_LETTERS]);
    assert.equal('letters' in it.saved(), false);
    assert.deepEqual(JSON.parse(fs.readFileSync(claudeSettings, 'utf8')), { model: 'fable' });
    assert.equal(boxIsOpen(), false);

    for (const body of [{ letters: 'yes' }, { letters: 1 }, { letters: null }]) assert.equal((await it.post('/api/setup/sending', body)).status, 400, JSON.stringify(body));
    // settings of Claude Code that cannot be read as settings: nothing is turned on, and it is said why
    fs.writeFileSync(claudeSettings, '{ broken');
    const refused = await it.post('/api/setup/sending', { letters: true });
    assert.equal(refused.status, 400);
    assert.match(refused.body.error, /не читается как настройки: в нём ничего не изменено/);
    assert.equal('letters' in it.saved(), false);
    assert.equal(boxIsOpen(), false);
    assert.equal(fs.readFileSync(claudeSettings, 'utf8'), '{ broken');
    assert.match((await it.told()).sending.letters.trouble, /не читается как настройки/, 'and the window is told as much');
    fs.writeFileSync(claudeSettings, JSON.stringify({ model: 'fable' }));
    assert.equal(it.saved().detail, 'full', 'what else the collector sends is as it was');
  });

  test('a letter as the person\'s own word: their rule is among their rules of Claude Code while the switch is on, and goes with the letters', async () => {
    const rule = path.join(it.home, '.claude', 'rules', 'agentograd-letters.md');
    const signIn = () => /^Мой знак: ([0-9a-f-]{19})$/m.exec(fs.readFileSync(rule, 'utf8'))![1];
    const word = (on: boolean) => it.post('/api/setup/word', { on });

    // where letters are not taken there is nothing to give the word to
    const early = await word(true);
    assert.deepEqual([early.status, early.body.error], [400, 'Сначала включите сообщения агентам.']);
    assert.equal(fs.existsSync(rule), false);
    assert.equal((await word(false)).status, 200, 'taking back what was not given is no trouble');

    assert.equal((await it.post('/api/setup/sending', { letters: true })).status, 200);
    assert.equal(fs.existsSync(rule), false, 'letters on: the rule is not put there by that');
    it.keeper.asked.length = 0;
    const before = it.saved();

    const on = await word(true);
    assert.deepEqual([on.status, on.body.said], [200, 'Готово: сообщение из Telegram теперь ваше слово. Правило записано в ваши правила Claude Code. Сессия читает их, когда её открывают: открытые раньше откройте заново.']);
    assert.deepEqual(on.body.sending.letters, { wanted: true, on: true, trouble: null, ownWord: true });
    const text = fs.readFileSync(rule, 'utf8');
    assert.match(text, /^<!-- agentograd:letters-rule/);
    assert.match(text, /# Письма из Telegram \(Агентоград\)/);
    const sign = signIn();
    assert.deepEqual(it.saved(), before, 'no setting of the collector is saved for it: the rule itself is what remembers');
    assert.deepEqual(it.keeper.asked.filter(question => question !== 'status'), [], 'and no program is started anew: the waiters look at the rule itself');
    // the page is told that the rule is there, and not what its sign is
    const told = await it.told();
    assert.equal(told.sending.letters.ownWord, true);
    assert.equal(JSON.stringify(told).includes(sign), false, 'the sign is told to nobody but the agents');
    noSecrets(told);

    assert.equal((await word(true)).status, 200);
    assert.equal(signIn(), sign, 'turned on twice: the same rule, with the sign the open sessions know');

    const off = await word(false);
    assert.deepEqual([off.status, off.body.said, off.body.sending.letters.ownWord], [200, 'Выключено: правило убрано. Сообщение из Telegram снова вопрос или поручение, но не согласие.', false]);
    assert.equal(fs.existsSync(rule), false);

    for (const body of [{}, { on: 'yes' }, { on: 1 }, { on: null }, { ownWord: true }]) assert.equal((await it.post('/api/setup/word', body)).status, 400, JSON.stringify(body));
    assert.equal(fs.existsSync(rule), false);

    // a file of that name that is somebody else's: refused in words, and left as it is
    fs.mkdirSync(path.dirname(rule), { recursive: true });
    fs.writeFileSync(rule, '# Mine\n');
    const refused = await word(true);
    assert.equal(refused.status, 400);
    assert.match(refused.body.error, /уже есть, и он не Агентограда: в нём ничего не изменено/);
    assert.equal(fs.readFileSync(rule, 'utf8'), '# Mine\n');
    fs.rmSync(rule);

    // the word goes with the letters: turned off, they leave no rule behind
    assert.equal((await word(true)).status, 200);
    assert.equal(fs.existsSync(rule), true);
    const lettersOff = await it.post('/api/setup/sending', { letters: false });
    assert.deepEqual(lettersOff.body.sending.letters, NO_LETTERS);
    assert.equal(fs.existsSync(rule), false);
    // (a request of another page, or one without the key of this one, gives nobody's word)
    assert.equal((await it.post('/api/setup/sending', { letters: true })).status, 200);
    assert.equal((await it.post('/api/setup/word', { on: true }, { key: 'not-the-key' })).status, 403);
    assert.equal((await it.post('/api/setup/word', { on: true }, { origin: 'https://evil.example' })).status, 403);
    assert.equal(fs.existsSync(rule), false);
    assert.equal((await it.post('/api/setup/sending', { letters: false })).status, 200);
  });

  test('the questions of the agents in Telegram: one hook more in the settings of Claude Code while the switch is on, and a part of the letters', async () => {
    const claudeSettings = path.join(it.home, '.claude', 'settings.json');
    const hooksNow = () => JSON.parse(fs.readFileSync(claudeSettings, 'utf8')).hooks || {};
    // without the letters there is nothing to hold a question for
    const early = await it.post('/api/setup/sending', { questions: true });
    assert.deepEqual([early.status, early.body.error], [400, 'Сначала включите сообщения агентам.']);
    assert.equal('questions' in it.saved(), false);

    assert.equal((await it.post('/api/setup/sending', { letters: true })).status, 200);
    assert.deepEqual(Object.keys(hooksNow()).sort(), ['SessionStart', 'Stop']);
    it.keeper.asked.length = 0;
    const on = await it.post('/api/setup/sending', { questions: true });
    assert.deepEqual([on.status, on.body.said], [200, 'Готово: вопросы агентов с вариантами ответа будут приходить и в Telegram, кнопками. В окне сессии вопрос остаётся как был: ответить можно там или в Telegram, кто первый.']);
    assert.deepEqual([on.body.sending.questions, on.body.sending.letters.on, it.saved().questions], [true, true, true]);
    assert.deepEqual(Object.keys(hooksNow()).sort(), ['PermissionRequest', 'SessionStart', 'Stop']);
    const [group] = hooksNow().PermissionRequest;
    // the hook starts the collector of this very copy as an asker, for the one tool that asks, and Claude Code waits for it
    const command = group.hooks[0].command.replace(/\//g, path.sep);
    assert.ok(group.matcher === 'AskUserQuestion' && group.hooks.length === 1 && !('asyncRewake' in group.hooks[0]) && command.includes(path.join(it.project, 'collector.ts')) && command.includes('hold-a-question'), JSON.stringify(group));
    assert.deepEqual(it.keeper.asked.filter(question => question !== 'status'), ['restart collector'], 'the collector is started anew: it is the one that tells the relay of a question');
    noSecrets(await it.told());

    // letters off: the hook goes with theirs; the choice is remembered, and comes back with the letters
    const lettersOff = await it.post('/api/setup/sending', { letters: false });
    assert.deepEqual([lettersOff.body.sending.letters.on, lettersOff.body.sending.questions, it.saved().questions], [false, true, true]);
    assert.deepEqual(JSON.parse(fs.readFileSync(claudeSettings, 'utf8')), { model: 'fable' });
    const lettersOn = await it.post('/api/setup/sending', { letters: true });
    assert.deepEqual([lettersOn.body.sending.letters.on, Object.keys(hooksNow()).sort()], [true, ['PermissionRequest', 'SessionStart', 'Stop']]);

    const off = await it.post('/api/setup/sending', { questions: false });
    assert.deepEqual([off.status, off.body.said, off.body.sending.questions, off.body.sending.letters.on], [200, 'Выключено: вопросы агентов остаются только в окне сессии.', false, true]);
    assert.equal('questions' in it.saved(), false);
    assert.deepEqual(Object.keys(hooksNow()).sort(), ['SessionStart', 'Stop']);
    for (const body of [{ questions: 'yes' }, { questions: 1 }, { questions: null }]) assert.equal((await it.post('/api/setup/sending', body)).status, 400, JSON.stringify(body));

    // a request that cannot be taken whole changes nothing: neither the hooks of Claude Code nor what is saved
    const before = [fs.readFileSync(claudeSettings, 'utf8'), JSON.stringify(it.saved())];
    for (const [body, error] of [
      [{ letters: false, questions: true }, /^Сначала включите сообщения агентам\.$/],
      [{ letters: false, detail: 'everything' }, /^Уровень деталей должен быть одним из: /],
      [{ questions: true, digest: 'yes' }, /^Неизвестное значение\.$/],
    ] as Array<[object, RegExp]>) {
      const answer = await it.post('/api/setup/sending', body);
      assert.equal(answer.status, 400, JSON.stringify(body));
      assert.match(answer.body.error, error);
      assert.deepEqual([fs.readFileSync(claudeSettings, 'utf8'), JSON.stringify(it.saved())], before, JSON.stringify(body));
    }
    assert.equal((await it.told()).sending.letters.on, true);
    // (and the two together, when they agree: letters with the questions at once)
    assert.equal((await it.post('/api/setup/sending', { letters: false })).status, 200);
    const both = await it.post('/api/setup/sending', { letters: true, questions: true });
    assert.deepEqual([both.status, both.body.sending.questions, both.body.sending.letters.on, Object.keys(hooksNow()).sort()], [200, true, true, ['PermissionRequest', 'SessionStart', 'Stop']]);
    assert.equal((await it.post('/api/setup/sending', { questions: false })).status, 200);
    assert.equal((await it.post('/api/setup/sending', { letters: false })).status, 200);
  });

  test('untied: the collector reports for nobody, and the link is offered again; tied again by whoever presses Start next', async () => {
    // (letters were on for the person the computer reported for, and were their own word: both go with the tie)
    const claudeSettings = path.join(it.home, '.claude', 'settings.json');
    const rule = path.join(it.home, '.claude', 'rules', 'agentograd-letters.md');
    assert.equal((await it.post('/api/setup/sending', { letters: true })).body.sending.letters.on, true);
    assert.equal((await it.post('/api/setup/word', { on: true })).body.sending.letters.ownWord, true);
    assert.equal((await it.post('/api/setup/sending', { questions: true })).body.sending.questions, true);
    it.keeper.asked.length = 0;
    const untied = await it.post('/api/setup/computer', { untie: true });
    assert.deepEqual([untied.status, untied.body.said], [200, 'Компьютер отвязан.']);
    assert.deepEqual([it.saved().code, it.saved().server, it.saved().person], [undefined, undefined, undefined]);
    assert.deepEqual([untied.body.sending.letters, 'letters' in it.saved(), JSON.parse(fs.readFileSync(claudeSettings, 'utf8'))], [NO_LETTERS, false, { model: 'fable' }]);
    assert.equal(fs.existsSync(rule), false, 'the word given for one person is not left for whoever the computer is tied to next');
    assert.deepEqual(['questions' in it.saved(), untied.body.sending.questions], [false, false], 'nor are their questions');
    assert.equal(it.saved().detail, 'full', 'what the collector sends is another matter');
    assert.deepEqual(it.keeper.asked.filter(question => question !== 'status'), ['restart collector']);
    assert.equal(untied.body.telegram.computer, null);
    assert.match(untied.body.telegram.link, /^https:\/\/t\.me\/kit_bot\?start=/);
    assert.equal((await it.post('/api/setup/computer', { untie: true })).status, 400, 'untied twice: said');
    assert.equal((await it.post('/api/setup/computer', {})).status, 400);

    await tiedBy(untied.body.telegram.link, { id: 7007, first_name: 'Борис' });
    assert.deepEqual(it.saved().person, { name: 'Борис', username: null });
  });

  test('a collector that reports to a relay elsewhere is none of this window\'s business: said, and left alone', async () => {
    const mine = it.saved();
    const port = Number(new URL(relay.base).port);
    try {
      // elsewhere: another computer, another port of this one, or this port spoken to in another way
      for (const server of ['https://relay.example', `http://localhost:${port + 1}`, `https://localhost:${port}`, `http://relay.example:${port}`, 'not an address']) {
        fs.writeFileSync(path.join(it.home, SETTINGS_NAME), JSON.stringify({ ...mine, server }));
        const { telegram } = await it.told();
        assert.deepEqual(telegram.computer, { where: 'elsewhere', server }, server);
        assert.equal(telegram.link, null, server);
        assert.equal((await it.post('/api/setup/computer', { untie: true })).status, 400, server);
      }
      await pause(3500);
      assert.equal(JSON.parse(fs.readFileSync(path.join(it.home, SETTINGS_NAME), 'utf8')).server, 'not an address', 'the town tied nothing meanwhile');
      // here: this computer by any of its names
      for (const server of [`http://localhost:${port}`, `http://127.0.0.1:${port}`, `http://localhost:${port}/`]) {
        fs.writeFileSync(path.join(it.home, SETTINGS_NAME), JSON.stringify({ ...mine, server }));
        assert.equal((await it.told()).telegram.computer.where, 'here', server);
      }
    } finally {
      fs.writeFileSync(path.join(it.home, SETTINGS_NAME), JSON.stringify(mine));
    }
  });

  test('a Start that was pressed while the computer was tied ties nothing, then or after the computer is untied', async () => {
    const before = it.saved();
    assert.ok(before.code, 'the computer is tied');
    // (the word of the moment is told to nobody while the computer is tied; the test asks the relay itself for it)
    const asked = await fetch(`${relay.base}/api/local/link`, { headers: { authorization: localAuthorization(relay.token) } });
    const word = new URL((await asked.json()).link).searchParams.get('start');
    relay.write(`/start ${word}`, { id: 9009, first_name: 'Поторопился' });
    await until(() => relay.sent().some(message => String(message.chat) === '9009' && /Этот компьютер теперь ваш/.test(message.text)), 'the relay took the word');
    await pause(3500);
    assert.deepEqual(it.saved(), before, 'tied as it was');

    assert.equal((await it.post('/api/setup/computer', { untie: true })).status, 200);
    await pause(4000);
    assert.equal(it.saved().code, undefined, 'untied, and not tied to whoever pressed Start before that');
    // whoever presses Start by the link that is offered now is the person
    await tiedBy((await it.told()).telegram.link, { id: 7007, first_name: 'Борис' });
    assert.deepEqual(it.saved().person, { name: 'Борис', username: null });
  });

  test('the bot is taken away: with it goes this computer\'s tie through it, and both programs are started anew', async () => {
    it.keeper.asked.length = 0;
    const answer = await it.post('/api/setup/telegram', { token: null });
    assert.deepEqual([answer.status, answer.body.said], [200, 'Telegram отключён: токен бота убран из файла .env.']);
    assert.equal(it.secrets(), `PORT=${new URL(relay.base).port}\n`);
    assert.deepEqual([it.saved().code, it.saved().server, it.saved().person], [undefined, undefined, undefined]);
    assert.deepEqual(it.keeper.asked.filter(question => question !== 'status'), ['restart tunnel collector']);
    assert.deepEqual(answer.body.telegram, { token: 'none', trouble: null, bot: null, address: null, link: null, computer: null });
  });

  test('the town asked nobody but this computer and the weather service it was given', () => {
    assert.doesNotMatch(it.town.printed(), /ASKED OUTSIDE/);
  });
});
