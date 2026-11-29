// The name of the town's city on its way to the page, through the real programs: the local server
// (server.ts) tells it to its own page, and a relay (relay.ts) passes on what a collector sent.
//
// Nothing leaves this computer here. The weather service is played by a function loaded into the
// server before it starts; the server runs in a home directory of its own; the relay runs in its
// --dev mode (no Telegram, loopback only) with a data directory of its own.

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ROOT, SETTINGS_NAME, REAL_SETTINGS, NOT_REDIRECTED, pause, freePort, environment, start, getJson, snapshot, devRelay } from '../testkit/programs.ts';
import { BERLIN, FORECAST, REPORT } from '../testkit/weather.ts';
import type { Weather } from '../types/facts.ts';

/** A resident of the relay of these tests (the kit does not name the type). */
type Resident = Parameters<Awaited<ReturnType<typeof devRelay>>['view']>[0];

describe('the name of the city from the computer to the page', () => {
  let sandbox: string;
  let real: ReturnType<typeof snapshot>;
  let homes = 0;

  before(() => {
    sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'agentograd-place-'));
    real = snapshot(REAL_SETTINGS);
  });

  after(() => {
    fs.rmSync(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    assert.deepEqual(snapshot(REAL_SETTINGS), real, `${REAL_SETTINGS} was touched`);
  });

  /** The home of a program started here; its clock is in no place, so that nothing is looked up by its time zone. */
  const inHome = (home: string, more = {}) => environment(home, { TZ: 'UTC', ...more });

  /**
   * The local server in a home of its own, with the weather service played by a function that is
   * loaded before the server starts (it answers every question with the forecast above).
   * @returns the started program and its address; null when its home could not be redirected
   */
  async function localServer(settings: object | null, args: string[] = []) {
    const home = path.join(sandbox, `home-${++homes}`);
    fs.mkdirSync(home);
    if (settings) fs.writeFileSync(path.join(home, SETTINGS_NAME), JSON.stringify(settings));
    const stage = path.join(home, 'stage.js');
    fs.writeFileSync(stage, `
      const path = require('path');
      const settings = require(path.join(process.cwd(), 'server', 'settings.ts'));
      if (!settings.SETTINGS_FILE.startsWith(${JSON.stringify(home)} + path.sep)) process.exit(${NOT_REDIRECTED});
      globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => (${JSON.stringify(FORECAST)}) });
    `);
    const port = await freePort();
    const program = start(['--require', stage, path.join(ROOT, 'server.ts'), ...args], inHome(home, { PORT: String(port) }));
    if (!(await program.saw(/Агентоград: http/))) {
      const status = await program.end();
      if (status === NOT_REDIRECTED) return null;
      assert.fail(`the server did not start (${status}):\n${program.printed()}`);
    }
    return { ...program, base: `http://127.0.0.1:${port}`, home };
  }

  /** What the page is told once the weather has come (or after a moment, when none is to come). */
  async function stateOf(server: NonNullable<Awaited<ReturnType<typeof localServer>>>, { weather }: { weather: boolean }) {
    for (const until = Date.now() + 5000; ;) {
      const state = await getJson(`${server.base}/api/state`);
      if (!weather || state.weather || Date.now() > until) return state;
      await pause(50);
    }
  }

  test('the local server tells its own page the weather and the name of the city alone', async t => {
    const server = await localServer({ city: 'Берлин', place: { ...BERLIN, for: 'city:Берлин', by: 'city' } });
    if (!server) return t.skip('the home directory of the started program could not be redirected');
    try {
      const state = await stateOf(server, { weather: true });
      assert.deepEqual(Object.keys(state).sort(), ['agents', 'day', 'place', 'serverTime', 'weather']);
      assert.deepEqual(state.weather, REPORT);
      assert.equal(state.place, 'Берлин', 'the city alone: not "Берлин, Германия", not where it is');
      assert.doesNotMatch(JSON.stringify(state), /Германия|52\.52|13\.41|latitude|longitude/);
      const health = await getJson(`${server.base}/api/health`);
      assert.deepEqual(health.weather, { place: 'Берлин, Германия', by: 'city', known: true });

      // the same reaches a page that listens to the stream
      const response = await fetch(`${server.base}/api/events`, { signal: AbortSignal.timeout(5000) });
      const reader = response.body!.getReader();
      let text = '';
      while (!/event: state\ndata: .*\n\n/s.test(text)) text += new TextDecoder().decode((await reader.read()).value);
      await reader.cancel();
      const pushed = JSON.parse(/event: state\ndata: (.*)\n\n/s.exec(text)![1]);
      assert.deepEqual([pushed.place, pushed.weather], ['Берлин', REPORT]);
    } finally {
      await server.end();
    }
  });

  test('a server told to have no weather tells of no city either, and one that has found no place yet names none', async t => {
    const off = await localServer({ city: 'Берлин', place: { ...BERLIN, for: 'city:Берлин', by: 'city' } }, ['--no-city']);
    if (!off) return t.skip('the home directory of the started program could not be redirected');
    try {
      const state = await stateOf(off, { weather: false });
      assert.deepEqual([state.weather, state.place], [null, null]);
      assert.equal((await getJson(`${off.base}/api/health`)).weather, null);
    } finally {
      await off.end();
    }

    // on a clock that is in no place, with no city named: no weather, no name, and nothing to find them by
    const nowhere = (await localServer(null))!;
    try {
      const state = await stateOf(nowhere, { weather: false });
      assert.deepEqual([state.weather, state.place], [null, null]);
    } finally {
      await nowhere.end();
    }
  });

  test('a relay passes the name of a city on as one clean line, with the weather it came with, to its owner alone', async () => {
    const relay = await devRelay(sandbox);
    try {
      const { anna, boris, push, view } = relay;
      const weather = { ...REPORT, at: Date.now() - 60e3 } as Weather;
      const shown = async (who: Resident) => {
        const { place, weather: told } = await view(who);
        return [place, told && told.tempC] as [string | null, number | null];
      };

      assert.deepEqual(await shown(anna), [null, null]);
      await push(anna, { weather, place: 'Томск' });
      assert.deepEqual(await shown(anna), ['Томск', 5]);
      assert.deepEqual(await shown(boris), [null, null], 'nobody else is told');

      // what a collector sends is not trusted: one line, of a sensible length, or nothing
      await push(anna, { weather, place: `  Ростов-\nна-Дону\u202E${'у'.repeat(80)}` });
      const [dirty] = await shown(anna);
      assert.match(dirty!, /^Ростов- на-Донуу+$/);
      assert.equal(dirty!.length, 40);
      for (const odd of [{ name: 'Томск', latitude: 52.5 }, ['Томск'], 5, true, '', '   ']) {
        await push(anna, { weather, place: odd as never });
        assert.deepEqual(await shown(anna), [null, 5], JSON.stringify(odd));
      }

      // a collector that does not tell its city (the usual case) has its weather shown without a name
      await push(anna, { weather });
      assert.deepEqual(await shown(anna), [null, 5]);
      // and a name without a weather is the name of nothing
      await push(anna, { place: 'Томск' });
      assert.deepEqual(await shown(anna), [null, null]);

      await push(boris, { weather: { ...weather, tempC: 20 }, place: 'Сочи' });
      assert.deepEqual(await shown(boris), ['Сочи', 20]);
      assert.deepEqual(await shown(anna), [null, null], 'and nobody is told of anybody else\'s');
    } finally {
      await relay.end();
    }
  });
});
