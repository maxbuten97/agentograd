// Where the town stands, kept from run to run (server/settings.ts, and server/weather.ts openWeather
// which reads and writes it): the programs are really started here, each in a temporary home
// directory, with the services played by functions loaded into them before they start.
//
// The settings of whoever runs the tests are never touched: that is checked at the end.

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

import { whereabouts } from '../server/whereabouts.ts';
import { ROOT } from '../testkit/modules.ts';
import { GEOCODING, BERLIN, FORECAST, REPORT, ADDRESS, POTSDAM, ADDRESS_ABROAD } from '../testkit/weather.ts';
import { SETTINGS_NAME, REAL_SETTINGS, NOT_REDIRECTED, snapshot, environment } from '../testkit/programs.ts';

// ---------------------------------------------------------------------------------------------
// The settings file and the programs that use it, in a home directory of their own
// ---------------------------------------------------------------------------------------------

describe('the settings file and the programs that keep the city in it', () => {
  let sandbox: string;
  let homes = 0;
  let real: ReturnType<typeof snapshot>;

  before(() => {
    sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'agentograd-weather-'));
    real = snapshot(REAL_SETTINGS);
  });

  after(() => {
    fs.rmSync(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    assert.deepEqual(snapshot(REAL_SETTINGS), real, `${REAL_SETTINGS} was touched`);
  });

  function freshHome() {
    const home = path.join(sandbox, `home-${++homes}`);
    fs.mkdirSync(home);
    return home;
  }

  /**
   * The environment of this process, with the home directory and the Claude folders pointed at `home`,
   * and the clock in a time zone that is no place, so that no weather is asked unless a test says so.
   */
  const inHome = (home: string, zone = 'UTC') => environment(home, { TZ: zone });

  const started = (home: string, zone?: string) => ({ env: inHome(home, zone), cwd: ROOT, encoding: 'utf8' as const, timeout: 60000, windowsHide: true });
  /** Runs a script in a process whose home is `home`; the script gets `home` and `args` as its arguments. */
  const runScript = (home: string, script: string, ...args: string[]) => spawnSync(process.execPath, ['-e', script, home, ...args], started(home));
  /** The same, on a clock in the time zone `zone`. */
  const runIn = (zone: string, home: string, script: string, ...args: string[]) => spawnSync(process.execPath, ['-e', script, home, ...args], started(home, zone));
  const runProgram = (home: string, program: string, args: string[]) => spawnSync(process.execPath, [path.join(ROOT, program), ...args], started(home));
  const describeRun = (result: ReturnType<typeof runProgram>) => `status ${result.status}, signal ${result.signal}, error ${result.error && result.error.message}\nstdout: ${result.stdout}\nstderr: ${result.stderr}`;

  /** The result a script printed, or null (with the test skipped) when its home could not be redirected. */
  function outputOf(t: test.TestContext, result: ReturnType<typeof runScript> | ReturnType<typeof runIn>) {
    if (result.status === NOT_REDIRECTED) {
      t.skip('the home directory of the started program could not be redirected');
      return null;
    }
    assert.equal(result.status, 0, describeRun(result));
    return JSON.parse(result.stdout);
  }

  /** The beginning of every script: the modules, and the check that the settings file is the temporary one. */
  const PREAMBLE = `
    const path = require('path');
    const fs = require('fs');
    const home = process.argv[1];
    const settings = require(path.join(process.cwd(), 'server', 'settings.ts'));
    if (!settings.SETTINGS_FILE.startsWith(home + path.sep)) process.exit(${NOT_REDIRECTED});
    const GEOCODING = ${JSON.stringify(GEOCODING)};
    const FORECAST = ${JSON.stringify(FORECAST)};
    const answer = body => ({ ok: true, status: 200, json: async () => body });
    const out = {};
    const print = () => process.stdout.write(JSON.stringify(out));
  `;

  test('two programs changing the settings at the same moment lose nothing and never leave the file half written', async t => {
    const home = freshHome();
    const writer = (field: string) => `${PREAMBLE}
      for (let i = 1; i <= 40; i++) {
        settings.saveSettings({ ${field}: i });
        // and reads in between: the file is whole whenever anybody looks
        const now = settings.readSettings();
        if (typeof now !== 'object') throw new Error('not settings');
      }
      out.done = true;
      print();
    `;
    const run = (field: string) => new Promise<{ status: number | null, stdout: string, stderr: string }>(resolve => {
      const child = spawn(process.execPath, ['-e', writer(field), home], { env: environment(home), cwd: ROOT, windowsHide: true });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', chunk => { stdout += chunk; });
      child.stderr.on('data', chunk => { stderr += chunk; });
      child.on('close', status => resolve({ status, stdout, stderr }));
    });
    const results = await Promise.all([run('code'), run('city'), run('detail')]);
    if (results.some(result => result.status === NOT_REDIRECTED)) {
      t.skip('the home directory of the started program could not be redirected');
      return;
    }
    for (const result of results) assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, SETTINGS_NAME), 'utf8')), { code: 40, city: 40, detail: 40 });
    assert.deepEqual(fs.readdirSync(home), [SETTINGS_NAME], 'no lock and no draft is left behind');
  });

  test('a lock left by a program that ended before it could take it away does not hold the others for ever', t => {
    const home = freshHome();
    const lock = path.join(home, `${SETTINGS_NAME}.lock`);
    fs.writeFileSync(lock, '');
    const longAgo = new Date(Date.now() - 60e3);
    fs.utimesSync(lock, longAgo, longAgo);
    const out = outputOf(t, runScript(home, `${PREAMBLE}
      out.saved = settings.saveSettings({ code: 'x' });
      print();
    `));
    if (!out) return;
    assert.deepEqual(out.saved, { code: 'x' });
    assert.deepEqual(fs.readdirSync(home), [SETTINGS_NAME]);
  });

  test('every program writes its own fields and leaves the others; a field set to null is removed', t => {
    const out = outputOf(t, runScript(freshHome(), `${PREAMBLE}
      out.atFirst = settings.readSettings();
      settings.saveSettings({ code: 'ag1.test', server: 'https://relay.example.test', detail: 'names', machine: 'm-1' });
      settings.saveSettings({ city: 'Берлин', place: { name: 'Берлин, Германия', latitude: 52.52, longitude: 13.41 } });
      out.both = settings.readSettings();
      out.returned = settings.saveSettings({ code: 'ag1.next' });
      out.forgotten = settings.saveSettings({ city: null, place: null });
      fs.writeFileSync(settings.SETTINGS_FILE, '{broken');
      try { settings.readSettings(); out.damaged = 'was read'; } catch (err) { out.damaged = err instanceof settings.SettingsError ? err.message : 'another error: ' + err; }
      try { settings.saveSettings({ city: 'Берлин' }); out.overwritten = true; } catch (err) { out.overwritten = false; }
      out.stillDamaged = fs.readFileSync(settings.SETTINGS_FILE, 'utf8');
      fs.writeFileSync(settings.SETTINGS_FILE, '[1, 2]');
      out.notAnObject = settings.readSettings();
      settings.forgetSettings();
      settings.forgetSettings();
      out.gone = !fs.existsSync(settings.SETTINGS_FILE);
      print();
    `));
    if (!out) return;
    const collector = { code: 'ag1.test', server: 'https://relay.example.test', detail: 'names', machine: 'm-1' };
    const weather = { city: 'Берлин', place: BERLIN };
    assert.deepEqual(out.atFirst, {});
    assert.deepEqual(out.both, { ...collector, ...weather });
    assert.deepEqual(out.returned, { ...collector, code: 'ag1.next', ...weather });
    assert.deepEqual(out.forgotten, { ...collector, code: 'ag1.next' });
    assert.match(out.damaged, /повреждён/);
    assert.equal(out.overwritten, false, 'a damaged file is not silently replaced');
    assert.equal(out.stillDamaged, '{broken');
    assert.deepEqual(out.notAnObject, {});
    assert.equal(out.gone, true);
  });

  test('openWeather: no city and a zone that is no place, no questions; a city found is remembered with its place; --no-city is no weather', t => {
    const home = freshHome();
    fs.writeFileSync(path.join(home, SETTINGS_NAME), JSON.stringify({ code: 'ag1.test', machine: 'm-1' }));
    const out = outputOf(t, runScript(home, `${PREAMBLE}
      const { openWeather } = require(path.join(process.cwd(), 'server', 'weather.ts'));
      const asked = [];
      const said = [];
      const fetch = async url => {
        asked.push(String(url));
        return answer(String(url).includes('geocoding') ? GEOCODING : FORECAST);
      };
      const options = { fetch, log: line => said.push(line), zone: 'Etc/UTC' };
      const settle = () => new Promise(resolve => setTimeout(resolve, 60));
      (async () => {
        out.withoutCity = openWeather({ city: null, forget: false }, options);
        out.askedWithoutCity = asked.length;
        out.saidWithoutCity = said.splice(0);
        // asked to find the place by itself on a clock that is in no place: it cannot, and changes nothing
        out.autoNowhere = openWeather({ city: null, auto: true, forget: false }, options);
        out.afterAutoNowhere = settings.readSettings();
        out.saidAutoNowhere = said.splice(0);
        out.askedAutoNowhere = asked.length;

        const first = openWeather({ city: 'Берлин', forget: false }, options);
        await settle();
        first.stop();
        out.report = first.current(Date.now());
        out.saved = settings.readSettings();
        out.askedFirst = asked.splice(0).map(url => new URL(url).hostname);
        out.saidFirst = said.splice(0);

        const second = openWeather({ city: null, forget: false }, options);
        await settle();
        second.stop();
        out.reportSecond = second.current(Date.now());
        out.askedSecond = asked.splice(0).map(url => new URL(url).hostname);
        out.saidSecond = said.splice(0);

        // the same request with a city already named: the city stays, and so does its weather
        const auto = openWeather({ city: null, auto: true, forget: false }, options);
        await settle();
        if (auto) auto.stop();
        out.reportAuto = auto && auto.current(Date.now());
        out.afterAuto = settings.readSettings();
        out.saidAuto = said.splice(0);
        out.askedAuto = asked.splice(0).map(url => new URL(url).hostname);

        out.forgot = openWeather({ city: null, forget: true }, options);
        out.afterForget = settings.readSettings();
        out.saidForget = said.splice(0);
        // switched off is off, also where the time zone has a city
        out.afterwards = openWeather({ city: null, forget: false }, { ...options, zone: 'Europe/Berlin' });
        out.askedAfterwards = asked.length;
        print();
      })();
    `));
    if (!out) return;
    assert.equal(out.withoutCity, null);
    assert.equal(out.askedWithoutCity, 0);
    assert.equal(out.saidWithoutCity.length, 1);
    assert.match(out.saidWithoutCity[0], /--city/);

    assert.deepEqual(out.report, REPORT);
    assert.deepEqual(out.saved, { code: 'ag1.test', machine: 'm-1', city: 'Берлин', place: { ...BERLIN, for: 'city:Берлин', by: 'city' } });
    assert.deepEqual(out.askedFirst, ['geocoding-api.open-meteo.com', 'api.open-meteo.com'], 'a named city: nobody is asked where the computer is');
    assert.equal(out.saidFirst.length, 1);
    assert.match(out.saidFirst[0], /Берлин, Германия/);
    assert.match(out.saidFirst[0], /open-meteo\.com/);

    assert.deepEqual(out.reportSecond, REPORT);
    assert.deepEqual(out.askedSecond, ['api.open-meteo.com'], 'the next run knows the place: the name is not sent again');
    assert.equal(out.saidSecond.length, 1);

    assert.equal(out.autoNowhere, null);
    assert.deepEqual(out.afterAutoNowhere, { code: 'ag1.test', machine: 'm-1' });
    assert.equal(out.saidAutoNowhere.length, 1);
    assert.match(out.saidAutoNowhere[0], /--city auto.*ничего не изменится/);
    assert.equal(out.askedAutoNowhere, 0);

    assert.deepEqual(out.afterAuto, out.saved, 'the city named before is not erased by a request that cannot be met');
    assert.deepEqual(out.reportAuto, REPORT);
    assert.deepEqual(out.askedAuto, ['api.open-meteo.com']);
    assert.equal(out.saidAuto.length, 2);
    assert.match(out.saidAuto[0], /--city auto.*ничего не изменится/);
    assert.match(out.saidAuto[1], /Берлин, Германия/);

    assert.equal(out.forgot, null);
    assert.deepEqual(out.afterForget, { code: 'ag1.test', machine: 'm-1', city: false });
    assert.equal(out.saidForget.length, 1);
    assert.equal(out.afterwards, null);
    assert.equal(out.askedAfterwards, 0);
  });

  test('with no city named the program finds the place: by the address when it is in the zone of the clock, otherwise by the zone; remembered for that zone', t => {
    const home = freshHome();
    const out = outputOf(t, runScript(home, `${PREAMBLE}
      const { openWeather } = require(path.join(process.cwd(), 'server', 'weather.ts'));
      const ADDRESS = ${JSON.stringify(ADDRESS)};
      const ADDRESS_ABROAD = ${JSON.stringify(ADDRESS_ABROAD)};
      const asked = [];
      const said = [];
      /** what the address service answers now; null: it is silent */
      let address = ADDRESS_ABROAD;
      const fetch = async url => {
        asked.push(String(url));
        const to = new URL(String(url)).hostname;
        if (to === 'ipwho.is') {
          if (!address) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
          return answer(address);
        }
        return answer(to.startsWith('geocoding') ? GEOCODING : FORECAST);
      };
      const settle = () => new Promise(resolve => setTimeout(resolve, 60));
      const run = async (choice, zone, answers) => {
        address = answers;
        const watch = openWeather(choice, { fetch, log: line => said.push(line), zone });
        await settle();
        if (watch) watch.stop();
        const ask = url => {
          const to = new URL(url);
          const name = to.searchParams.get('name');
          return name ? to.hostname + ':' + name : to.hostname;
        };
        return { report: watch && watch.current(Date.now()), asked: asked.splice(0).map(ask), said: said.splice(0), saved: settings.readSettings() };
      };
      const nothing = { city: null, auto: false, forget: false };
      const anew = { city: null, auto: true, forget: false };
      (async () => {
        out.vpn = await run(nothing, 'Europe/Berlin', ADDRESS_ABROAD);
        out.again = await run(nothing, 'Europe/Berlin', null);
        out.atHome = await run(nothing, 'Europe/Berlin', ADDRESS);
        out.vpnAgain = await run(nothing, 'Europe/Berlin', ADDRESS_ABROAD);
        out.moved = await run(nothing, 'America/New_York', ADDRESS_ABROAD);
        out.named = await run({ city: 'Берлин, США', auto: false, forget: false }, 'Europe/Berlin', ADDRESS);
        out.back = await run(anew, 'Europe/Berlin', ADDRESS);
        out.anew = await run(anew, 'Europe/Berlin', ADDRESS_ABROAD);
        print();
      })();
    `));
    if (!out) return;
    const american = { name: 'Берлин, Нью-Гэмпшир, США', latitude: 44.47, longitude: -71.19 };
    const byZone = { place: { ...BERLIN, for: 'zone:Europe/Berlin', by: 'zone' } };
    const byAddress = { place: { ...POTSDAM, for: 'zone:Europe/Berlin', by: 'address' } };

    // behind a VPN: the address is asked, not believed, and the city of the zone is asked for by the name of the zone
    assert.deepEqual(out.vpn.report, REPORT);
    assert.deepEqual(out.vpn.asked, ['ipwho.is', 'geocoding-api.open-meteo.com:Berlin', 'api.open-meteo.com']);
    assert.deepEqual(out.vpn.saved, byZone, 'no city is written down: it was not named');
    assert.equal(out.vpn.said.length, 2);
    assert.match(out.vpn.said[0], /Амстердам.*VPN/);
    assert.match(out.vpn.said[1], /Берлин, Германия — город часового пояса/);

    // the next run in the same zone knows the place, and says which it is while the address service is silent
    assert.deepEqual(out.again.asked, ['ipwho.is', 'api.open-meteo.com']);
    assert.deepEqual(out.again.report, REPORT);
    assert.equal(out.again.said.length, 1);
    assert.match(out.again.said[0], /Берлин, Германия — город часового пояса/);
    assert.deepEqual(out.again.saved, byZone);

    // without the VPN the address is in the zone: the town moves to its city, and that is remembered
    assert.deepEqual(out.atHome.asked, ['ipwho.is', 'api.open-meteo.com'], 'no name is looked up');
    assert.deepEqual(out.atHome.saved, byAddress);
    assert.match(out.atHome.said.at(-1), /Потсдам, Бранденбург, Германия — город определён по интернет-адресу \(ipwho\.is\)/);
    assert.deepEqual(out.atHome.report, REPORT);

    // the VPN again: the place found by the address stands
    assert.deepEqual(out.vpnAgain.asked, ['ipwho.is', 'api.open-meteo.com']);
    assert.deepEqual(out.vpnAgain.saved, byAddress);
    assert.match(out.vpnAgain.said[0], /Потсдам.*по интернет-адресу/);

    // in another zone the place is looked up for that zone, and must lie in it: the answers here have none
    assert.deepEqual(out.moved.asked, ['ipwho.is', 'geocoding-api.open-meteo.com:New York']);
    assert.equal(out.moved.report, null);
    assert.match(out.moved.said.join('\n'), /America\/New_York/);
    assert.deepEqual(out.moved.saved, byAddress, 'a place not found replaces nothing');

    // a city named goes before everything, nobody is asked where the computer is, and it is written down
    assert.deepEqual(out.named.asked, ['geocoding-api.open-meteo.com:Берлин', 'api.open-meteo.com']);
    assert.deepEqual(out.named.saved, { city: 'Берлин, США', place: { ...american, for: 'city:Берлин, США', by: 'city' } });

    // --city auto: the program finds the place again
    assert.deepEqual(out.back.asked, ['ipwho.is', 'api.open-meteo.com']);
    assert.deepEqual(out.back.saved, byAddress);
    assert.deepEqual(out.back.report, REPORT);

    // ... and anew: what it found before is not kept when the address cannot be believed now
    assert.deepEqual(out.anew.asked, ['ipwho.is', 'geocoding-api.open-meteo.com:Berlin', 'api.open-meteo.com']);
    assert.deepEqual(out.anew.saved, byZone);
  });

  test('a city that is not found is not remembered, and the one remembered before stays', t => {
    const home = freshHome();
    const before = { code: 'ag1.test', city: 'Берлин', place: BERLIN };
    fs.writeFileSync(path.join(home, SETTINGS_NAME), JSON.stringify(before));
    const out = outputOf(t, runScript(home, `${PREAMBLE}
      const { openWeather } = require(path.join(process.cwd(), 'server', 'weather.ts'));
      const said = [];
      const fetch = async () => answer({ generationtime_ms: 0.05 });
      (async () => {
        const watch = openWeather({ city: 'Нигдеград', forget: false }, { fetch, log: line => said.push(line) });
        await new Promise(resolve => setTimeout(resolve, 60));
        out.report = watch.current(Date.now());
        out.timer = watch.timer;
        out.saved = settings.readSettings();
        out.said = said;
        print();
      })();
    `));
    if (!out) return;
    assert.equal(out.report, null);
    assert.equal(out.timer, null, 'it is not asked about again');
    assert.deepEqual(out.saved, before);
    assert.equal(out.said.length, 1);
    assert.match(out.said[0], /Нигдеград/);
  });

  /**
   * The collector, run for a moment with the network played by a function; prints what it asked whom,
   * and the settings. Its second argument is what the address service answers (JSON); without one it is silent.
   */
  const COLLECTOR = `${PREAMBLE}
    const calls = [];
    const whereabouts = process.argv[3] ? JSON.parse(process.argv[3]) : null;
    globalThis.fetch = async (url, options = {}) => {
      const address = String(url);
      const headers = options.headers || {};
      calls.push({ url: address, body: options.body ? JSON.parse(options.body) : null, signed: Boolean(headers.authorization) });
      if (address.startsWith('https://ipwho.is/')) {
        if (!whereabouts) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
        return answer(whereabouts);
      }
      if (address.startsWith('https://geocoding-api.open-meteo.com/')) return answer(GEOCODING);
      if (address.startsWith('https://api.open-meteo.com/')) return answer(FORECAST);
      return answer({ ok: true });
    };
    const lines = [];
    console.log = line => lines.push(String(line));
    console.error = line => lines.push(String(line));
    require(path.join(process.cwd(), 'server', 'collector.ts')).main(JSON.parse(process.argv[2]));
    setTimeout(() => {
      out.calls = calls;
      out.lines = lines;
      out.saved = settings.readSettings();
      print();
      process.exit(0);
    }, 1600);
  `;
  /** What the collector's `fetch` was asked (as the script prints it): the body is the parsed JSON, null when there was none. */
  type Call = { url: string, body: Record<string, unknown> | null, signed: boolean };
  /** A push to the relay always has a body. */
  type Push = Call & { body: Record<string, unknown> };
  const pushesOf = (calls: Call[]) => calls.filter(call => call.url === 'http://relay.example.test/api/collector/push') as Push[];
  const weatherCalls = (calls: Call[]) => calls.filter(call => new URL(call.url).hostname.endsWith('open-meteo.com'));
  const addressCalls = (calls: Call[]) => calls.filter(call => new URL(call.url).hostname === 'ipwho.is');
  const PAIRED = ['--code', 'ag1.test.1.code', '--server', 'http://relay.example.test'];

  /**
   * Nothing a push says tells where the town is: the place it has for the name of the city is empty,
   * and neither a name nor a coordinate is anywhere else in it.
   */
  function saysNothingOfThePlace(push: Push) {
    const { place, ...rest } = push.body;
    assert.equal(place, null, 'the name of the city is not sent unless the person said so');
    assert.doesNotMatch(JSON.stringify(rest), /Berlin|Берлин|Потсдам|Бранденбург|Германия|52\.52|13\.41|52\.4|13\.07|latitude|longitude|place|city|zone|Europe/);
  }

  test('the collector remembers the city beside its own settings, and sends the relay the weather alone', t => {
    const home = freshHome();
    const out = outputOf(t, runScript(home, COLLECTOR, JSON.stringify([...PAIRED, '--city', 'Берлин'])));
    if (!out) return;

    assert.deepEqual({ ...out.saved, machine: 'any' }, { code: 'ag1.test.1.code', server: 'http://relay.example.test', detail: 'names', machine: 'any', city: 'Берлин', place: { ...BERLIN, for: 'city:Берлин', by: 'city' } });
    assert.match(out.saved.machine, /^[0-9a-f-]{36}$/);

    const pushes = pushesOf(out.calls);
    assert.ok(pushes.length >= 2, `a push at once and another when the weather came: ${JSON.stringify(out.calls.map((call: Call) => call.url))}`);
    assert.equal(pushes[0].body.weather, null, 'the weather is not known yet when the first report goes');
    assert.deepEqual(pushes.at(-1)!.body.weather, REPORT);
    for (const push of pushes) {
      assert.equal(push.signed, true);
      saysNothingOfThePlace(push);
    }

    const asked = weatherCalls(out.calls);
    assert.deepEqual(asked.map(call => new URL(call.url).hostname).slice(0, 2), ['geocoding-api.open-meteo.com', 'api.open-meteo.com']);
    for (const call of asked) {
      assert.equal(call.signed, false, 'the personal code is not sent to the weather service');
      assert.equal(call.body, null);
      assert.doesNotMatch(call.url, /ag1|relay\.example|machine/);
    }
    assert.deepEqual(addressCalls(out.calls), [], 'the city was named: nobody is asked where the computer is');
    assert.ok(out.lines.some((line: string) => /Погода: Берлин, Германия/.test(line)), out.lines.join('\n'));

    // the next run needs no --city; --no-city ends it
    const again = outputOf(t, runScript(home, COLLECTOR, JSON.stringify([])));
    assert.deepEqual(again.saved, out.saved);
    assert.deepEqual(weatherCalls(again.calls).map(call => new URL(call.url).hostname), ['api.open-meteo.com'], 'the place is known: only its weather is asked');
    assert.deepEqual(pushesOf(again.calls).at(-1)!.body.weather, REPORT);

    const off = outputOf(t, runScript(home, COLLECTOR, JSON.stringify(['--no-city'])));
    const { city, place, ...collectorsOwn } = out.saved;
    assert.deepEqual(off.saved, { ...collectorsOwn, city: false });
    assert.deepEqual([...weatherCalls(off.calls), ...addressCalls(off.calls)], []);
    assert.ok(pushesOf(off.calls).length >= 1);
    for (const push of pushesOf(off.calls)) assert.equal(push.body.weather, null);
  });

  test('--show-city: the name of the city, and nothing more of the place, goes with the weather until --hide-city', t => {
    const home = freshHome();
    const shown = outputOf(t, runScript(home, COLLECTOR, JSON.stringify([...PAIRED, '--city', 'Берлин', '--show-city'])));
    if (!shown) return;
    assert.equal(shown.saved.showCity, true);
    assert.ok(shown.lines.some((line: string) => /--hide-city/.test(line)), shown.lines.join('\n'));
    const withWeather = pushesOf(shown.calls).filter(push => push.body.weather);
    assert.ok(withWeather.length >= 1);
    for (const push of withWeather) {
      assert.equal(push.body.place, 'Берлин', 'the city alone: not its region or country');
      const { place, ...rest } = push.body;
      assert.doesNotMatch(JSON.stringify(rest), /Берлин|Германия|52\.52|13\.41|latitude|longitude|place|city/);
    }
    // (before the place is found there is no name to send)
    assert.equal(pushesOf(shown.calls)[0].body.place, null);

    // remembered: the next run sends it without being told again
    const again = outputOf(t, runScript(home, COLLECTOR, JSON.stringify([])));
    assert.equal(again.saved.showCity, true);
    assert.equal(pushesOf(again.calls).at(-1)!.body.place, 'Берлин');

    // --hide-city: no longer sent, and no longer written down
    const hidden = outputOf(t, runScript(home, COLLECTOR, JSON.stringify(['--hide-city'])));
    assert.equal('showCity' in hidden.saved, false);
    assert.deepEqual(pushesOf(hidden.calls).at(-1)!.body.weather, REPORT);
    for (const push of pushesOf(hidden.calls)) saysNothingOfThePlace(push);
    const after = outputOf(t, runScript(home, COLLECTOR, JSON.stringify([])));
    for (const push of pushesOf(after.calls)) saysNothingOfThePlace(push);

    // without the weather there is no city to show
    const off = outputOf(t, runScript(home, COLLECTOR, JSON.stringify(['--show-city', '--no-city'])));
    for (const push of pushesOf(off.calls)) assert.deepEqual([push.body.weather, push.body.place], [null, null]);

    const both = runProgram(freshHome(), 'collector.ts', [...PAIRED, '--show-city', '--hide-city']);
    assert.equal(both.status, 2, describeRun(both));
    assert.match(both.stderr, /--show-city и --hide-city/);
  });

  test('with no city named the collector finds the place by its address, and still tells the relay nothing of where it is', t => {
    const home = freshHome();
    const out = outputOf(t, runIn('Europe/Berlin', home, COLLECTOR, JSON.stringify(PAIRED), JSON.stringify(ADDRESS)));
    if (!out) return;
    assert.equal(addressCalls(out.calls).length, 1);
    for (const call of addressCalls(out.calls)) {
      assert.equal(call.signed, false, 'the personal code is not sent to the address service');
      assert.equal(call.body, null);
      assert.doesNotMatch(call.url, /ag1|relay\.example|machine/);
    }
    assert.deepEqual(weatherCalls(out.calls).map(call => new URL(call.url).searchParams.get('name') || 'forecast'), ['forecast'], 'no name is looked up');
    assert.deepEqual(pushesOf(out.calls).at(-1)!.body.weather, REPORT);
    for (const push of pushesOf(out.calls)) saysNothingOfThePlace(push);
    assert.deepEqual(out.saved.place, { ...POTSDAM, for: 'zone:Europe/Berlin', by: 'address' });
    assert.equal(out.saved.city, undefined);
    assert.ok(out.lines.some((line: string) => /Потсдам.*по интернет-адресу/.test(line)), out.lines.join('\n'));

    // told to show the city, it shows the one it found
    const shown = outputOf(t, runIn('Europe/Berlin', home, COLLECTOR, JSON.stringify(['--show-city']), JSON.stringify(ADDRESS)));
    assert.equal(pushesOf(shown.calls).at(-1)!.body.place, 'Потсдам');
  });

  test('behind a VPN, or with a silent address service, the collector reports the weather of the city of its time zone', t => {
    for (const whereabouts of [JSON.stringify(ADDRESS_ABROAD), '']) {
      const out = outputOf(t, runIn('Europe/Berlin', freshHome(), COLLECTOR, JSON.stringify(PAIRED), whereabouts));
      if (!out) return;
      assert.deepEqual(weatherCalls(out.calls).map(call => new URL(call.url).searchParams.get('name') || 'forecast'), ['Berlin', 'forecast']);
      assert.deepEqual(pushesOf(out.calls).at(-1)!.body.weather, REPORT);
      for (const push of pushesOf(out.calls)) saysNothingOfThePlace(push);
      assert.deepEqual(out.saved.place, { ...BERLIN, for: 'zone:Europe/Berlin', by: 'zone' });
      assert.equal(out.saved.city, undefined);
      assert.equal(out.lines.some((line: string) => /VPN/.test(line)), Boolean(whereabouts), out.lines.join('\n'));
    }
  });

  test('in a time zone that is no place, and with no city named, the collector asks nobody anything', t => {
    const out = outputOf(t, runScript(freshHome(), COLLECTOR, JSON.stringify(PAIRED), JSON.stringify(ADDRESS)));
    if (!out) return;
    assert.deepEqual([...weatherCalls(out.calls), ...addressCalls(out.calls)], []);
    assert.deepEqual(Object.keys(out.saved).sort(), ['code', 'detail', 'machine', 'server']);
    for (const push of pushesOf(out.calls)) assert.equal(push.body.weather, null);
  });

  test('what stands in the settings file for the code, or for the name of the computer, and is no text is taken for nothing said', t => {
    // a code that is no text is no code: the collector asks for one, and reports to nobody by what stood there
    const home = freshHome();
    fs.writeFileSync(path.join(home, SETTINGS_NAME), JSON.stringify({ code: 5, server: 'http://relay.example.test' }));
    const refused = runProgram(home, 'collector.ts', ['--no-city']);
    assert.equal(refused.status, 2, describeRun(refused));
    assert.match(refused.stderr, /Нужен личный код/);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, SETTINGS_NAME), 'utf8')), { code: 5, server: 'http://relay.example.test' }, 'the file is left as it was');

    // a name of the computer that is no text is no name: the computer is given one, as on its first run
    const second = freshHome();
    fs.writeFileSync(path.join(second, SETTINGS_NAME), JSON.stringify({ code: 'ag1.test.1.code', server: 'http://relay.example.test', machine: 5 }));
    const out = outputOf(t, runScript(second, COLLECTOR, JSON.stringify(['--no-city'])));
    if (!out) return;
    assert.match(out.saved.machine, /^[0-9a-f-]{36}$/);
    assert.ok(pushesOf(out.calls).length >= 1);
    for (const push of pushesOf(out.calls)) assert.equal(push.body.machine, out.saved.machine, 'the computer reports by the name it was given');
  });

  test('the usage of both programs names the flags; a mistake in them ends with 2 before anything is started or written', () => {
    for (const program of ['server.ts', 'collector.ts']) {
      const home = freshHome();
      const help = runProgram(home, program, ['--help']);
      assert.equal(help.status, 0, describeRun(help));
      // (every service anything is asked from is named)
      for (const flag of ['--city', '--no-city', '--help', 'open-meteo.com', 'ipwho.is']) assert.ok(help.stdout.includes(flag), `${program} --help mentions ${flag}`);
      for (const flag of ['--show-city', '--hide-city']) assert.equal(help.stdout.includes(flag), program === 'collector.ts', `${program} --help and ${flag}`);
      assert.equal(runProgram(home, program, ['-h']).stdout, help.stdout);

      for (const args of [['--frobnicate'], ['--city'], ['--city='], ['--city', 'Берлин', '--no-city'], ['city']]) {
        const result = runProgram(home, program, args);
        assert.equal(result.status, 2, `${program} ${args.join(' ')}\n${describeRun(result)}`);
        assert.ok(result.stderr.includes('--city'), `the usage is shown\n${describeRun(result)}`);
        assert.equal(result.stdout, '', describeRun(result));
      }
      assert.deepEqual(fs.readdirSync(home), [], `${program} wrote nothing`);
    }
  });
});
