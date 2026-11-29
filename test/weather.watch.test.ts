// Keeping the weather of the town current (server/weather.ts WeatherWatch): asking the weather
// service again and again, finding the place by itself when the person named none (by the internet
// address, or by the time zone), and what the command line says about the city (server/args.ts).
//
// No request leaves this computer here: the weather service and the address service are played by
// functions (testkit/weather.ts).

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { REFRESH_MS, STALE_MS, ADDRESS_EVERY_MS } from '../server/weather.ts';
import { ADDRESS_URL } from '../server/whereabouts.ts';
import { UsageError, readFlags, CITY_FLAGS, cityAsked } from '../server/args.ts';
import { GEOCODING, BERLIN, FORECAST, REPORT, ADDRESS, POTSDAM, ADDRESS_ABROAD, ok, unreachable, service, watchOver, watchByItself } from '../testkit/weather.ts';
import type { Place } from '../server/forecast.ts';

// ---------------------------------------------------------------------------------------------
// Keeping the weather current
// ---------------------------------------------------------------------------------------------

describe('WeatherWatch', () => {
  test('finds the place once, then asks only for its weather; while all is well it says nothing', async () => {
    const net = service({ place: () => ok(GEOCODING), weather: () => ok(FORECAST) });
    const { watch, said, found, time } = watchOver(net);
    assert.equal(watch.current(time.now), null, 'nothing is known before the first answer');

    assert.equal(await watch.refresh(), REFRESH_MS);
    assert.deepEqual(watch.current(time.now), REPORT);
    assert.deepEqual(found, [BERLIN]);
    assert.deepEqual(net.asked.map(request => new URL(request.url).hostname), ['geocoding-api.open-meteo.com', 'api.open-meteo.com']);

    assert.equal(await watch.refresh(), REFRESH_MS);
    assert.equal(net.asked.length, 3);
    assert.equal(new URL(net.asked[2].url).hostname, 'api.open-meteo.com');
    assert.equal(found.length, 1);
    assert.deepEqual(said, []);
  });

  test('a place known from an earlier run is not looked up again', async () => {
    const net = service({ place: () => { throw new Error('the name must not be sent again'); }, weather: () => ok(FORECAST) });
    const { watch, found, time } = watchOver(net, { place: BERLIN });
    assert.equal(await watch.refresh(), REFRESH_MS);
    assert.deepEqual(watch.current(time.now), REPORT);
    assert.deepEqual(found, []);
    assert.equal(net.asked.length, 1);
  });

  test('the service is sent an address and nothing about who asks', async () => {
    const net = service({ place: () => ok(GEOCODING), weather: () => ok(FORECAST) });
    const { watch } = watchOver(net);
    await watch.refresh();
    for (const { options } of net.asked) {
      assert.deepEqual(Object.keys(options!).sort(), ['headers', 'signal']);
      assert.deepEqual(options!.headers, { accept: 'application/json' });
    }
  });

  test('a city the service does not know is said once, and not asked about again', async () => {
    const net = service({ place: () => ok({ generationtime_ms: 0.05 }), weather: () => { throw new Error('there is no place to ask about'); } });
    const { watch, said, found, time } = watchOver(net, { city: 'Нигдеград' });
    assert.equal(await watch.refresh(), null);
    assert.equal(said.length, 1);
    assert.match(said[0], /Нигдеград/);
    assert.match(said[0], /--city/);
    assert.deepEqual(found, []);
    assert.equal(watch.current(time.now), null);
    assert.equal(net.asked.length, 1);
    assert.equal(watch.notFound, true, 'and whoever looks at the watch can tell');
  });

  test('a city that is found is not "not found"; nor is one the service was silent about', async () => {
    const found = watchOver(service({ place: () => ok(GEOCODING), weather: () => ok(FORECAST) }));
    await found.watch.refresh();
    assert.equal(found.watch.notFound, false);
    const silent = watchOver(service({ place: () => unreachable(), weather: () => ok(FORECAST) }));
    await silent.watch.refresh();
    assert.deepEqual([silent.watch.notFound, silent.watch.failing], [false, true]);
  });

  test('a watch that is stopped while it is asking has nothing to say any more: another has its town now', async () => {
    // the answer about the place comes when the test lets it
    let answer;
    const net = service({ place: () => new Promise(resolve => { answer = resolve; }), weather: () => ok(FORECAST) });
    for (const reply of [ok(GEOCODING), ok({ generationtime_ms: 0.05 })]) {
      const { watch, said, found, time } = watchOver(net);
      const round = watch.refresh();
      await new Promise(resolve => setImmediate(resolve));
      watch.stop();
      answer!(reply);
      await round;
      assert.deepEqual([found, said], [[], []], 'neither a place nor a word');
      assert.deepEqual([watch.place, watch.current(time.now)], [null, null]);
    }
    assert.deepEqual(net.whom(), ['name', 'name'], 'and no weather was asked for a place nobody wants any more');
  });

  test('a silent service is tried again, sooner at first; its silence and its return are said once each', async () => {
    let down = true;
    const net = service({ place: () => ok(GEOCODING), weather: () => (down ? unreachable() : ok(FORECAST)) });
    const { watch, said, time } = watchOver(net, { place: BERLIN });

    const waits: Array<number | null> = [];
    for (let i = 0; i < 8; i++) waits.push(await watch.refresh());
    assert.ok(waits[0]! < REFRESH_MS / 4, 'the first retry comes soon');
    waits.slice(1).forEach((wait, i) => assert.equal(wait, Math.min(waits[i]! * 2, REFRESH_MS), `try ${i + 2}`));
    assert.equal(waits.at(-1), REFRESH_MS);
    assert.equal(said.length, 1);
    assert.match(said[0], /ECONNRESET/);
    assert.equal(watch.current(time.now), null);

    down = false;
    assert.equal(await watch.refresh(), REFRESH_MS);
    assert.equal(said.length, 2);
    assert.deepEqual(watch.current(time.now), REPORT);

    down = true;
    assert.equal(await watch.refresh(), waits[0], 'after a recovery the retries start from the beginning');
    assert.equal(said.length, 3);
    assert.deepEqual(watch.current(time.now), REPORT, 'the last answer stands while it is fresh');
  });

  test('an answer too old says nothing about the weather now', async () => {
    const net = service({ place: () => ok(GEOCODING), weather: () => ok(FORECAST) });
    const { watch, time } = watchOver(net, { place: BERLIN });
    await watch.refresh();
    time.now += STALE_MS;
    assert.deepEqual(watch.current(time.now), REPORT);
    time.now += 1;
    assert.equal(watch.current(time.now), null);
  });

  test('a refusal, a reply that is not JSON and a reply without weather are all "no answer"', async () => {
    const replies = [
      { ok: false, status: 500, json: async () => ({ error: true }) },
      { ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } },
      ok({ generationtime_ms: 0.1 }),
      Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }),
    ];
    for (const reply of replies) {
      const net = service({ place: () => ok(GEOCODING), weather: () => reply });
      const { watch, said, time } = watchOver(net, { place: BERLIN });
      const wait = (await watch.refresh())!;
      assert.ok(wait > 0 && wait < REFRESH_MS, 'it will be tried again');
      assert.equal(said.length, 1);
      assert.equal(watch.current(time.now), null);
    }
  });

  test('a fault that is not the service\'s is not passed off as its silence', async () => {
    const net = service({ place: () => ok(GEOCODING), weather: () => ok(FORECAST) });
    const { watch, said } = watchOver(net, { onPlace: () => { throw new RangeError('the disk is full'); } });
    await assert.rejects(watch.refresh(), RangeError);
    assert.deepEqual(said, []);
  });

  test('once started it asks by itself, and stops when told to', async () => {
    const net = service({ place: () => ok(GEOCODING), weather: () => ok(FORECAST) });
    const { watch, time } = watchOver(net, { place: BERLIN });
    assert.equal(watch.start(), watch);
    for (let i = 0; i < 5 && !watch.timer; i++) await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(watch.current(time.now), REPORT);
    assert.ok(watch.timer, 'the next question is scheduled');
    assert.equal(watch.timer.hasRef(), false, 'a pending question keeps no program alive');
    watch.stop();
    assert.equal(net.asked.length, 1);
  });

  test('a city the person named is not checked against anything: the address service is never asked', async () => {
    const net = service({ place: () => ok(GEOCODING), weather: () => ok(FORECAST), address: () => { throw new Error('nobody asked where the computer is'); } });
    const { watch, foundBy, time } = watchOver(net);
    await watch.refresh();
    time.now += ADDRESS_EVERY_MS * 3;
    await watch.refresh();
    assert.deepEqual(net.whom(), ['name', 'weather', 'weather']);
    assert.deepEqual(foundBy, ['city']);
    assert.equal(watch.by, 'city');
  });
});

describe('WeatherWatch: the place the program finds out by itself', () => {
  test('the city of the internet address, when it lies in the time zone of the clock: no name is looked up', async () => {
    const net = service({ address: () => ok(ADDRESS), place: () => { throw new Error('the city of the zone is not needed'); }, weather: () => ok(FORECAST) });
    const { watch, said, found, foundBy, time } = watchByItself(net);
    assert.equal(await watch.refresh(), REFRESH_MS);
    // the weather that is asked for is the weather of that place
    const weather = new URL(net.asked[1].url);
    assert.equal(weather.hostname, 'api.open-meteo.com');
    assert.deepEqual([weather.searchParams.get('latitude'), weather.searchParams.get('longitude')], ['52.4', '13.07']);
    assert.deepEqual(net.whom(), ['address', 'weather']);
    assert.deepEqual(found, [POTSDAM]);
    assert.deepEqual(foundBy, ['address']);
    assert.equal(watch.by, 'address');
    assert.deepEqual(watch.current(time.now), REPORT);
    assert.deepEqual(said, []);
  });

  test('an address in another time zone (a VPN) is not believed, and said once: the city of the zone it is', async () => {
    let abroad = ADDRESS_ABROAD;
    const net = service({ address: () => ok(abroad), place: () => ok(GEOCODING), weather: () => ok(FORECAST) });
    const { watch, said, found, foundBy, time } = watchByItself(net);
    assert.equal(await watch.refresh(), REFRESH_MS);
    assert.deepEqual(net.whom(), ['address', 'name', 'weather']);
    assert.deepEqual(found, [BERLIN]);
    assert.deepEqual(foundBy, ['zone']);
    assert.equal(said.length, 1);
    assert.match(said[0], /Амстердам/);
    assert.match(said[0], /Europe\/Berlin/);
    assert.match(said[0], /VPN/);
    assert.deepEqual(watch.current(time.now), REPORT);

    // for the rest of the day's quarter it is not asked again; then it is, and the same answer is not said again
    await watch.refresh();
    time.now += ADDRESS_EVERY_MS - 1;
    await watch.refresh();
    assert.deepEqual(net.whom(), ['weather', 'weather']);
    time.now += 1;
    await watch.refresh();
    assert.deepEqual(net.whom(), ['address', 'weather']);
    assert.equal(said.length, 1);
    assert.deepEqual(found, [BERLIN], 'the town stays where it is');

    // the VPN comes out in another city: that is news
    abroad = { ...ADDRESS_ABROAD, city: 'Париж', country_code: 'FR', timezone: { id: 'Europe/Paris' } };
    time.now += ADDRESS_EVERY_MS;
    await watch.refresh();
    assert.equal(said.length, 2);
    assert.match(said[1], /Париж/);
  });

  test('the VPN is switched off: the address is believed, and the town moves from the city of the zone to the real one', async () => {
    let answer = ADDRESS_ABROAD;
    const net = service({ address: () => ok(answer), place: () => ok(GEOCODING), weather: () => ok(FORECAST) });
    const { watch, found, foundBy, time } = watchByItself(net);
    await watch.refresh();
    assert.deepEqual(found, [BERLIN]);

    answer = ADDRESS;
    time.now += ADDRESS_EVERY_MS;
    await watch.refresh();
    assert.deepEqual(found, [BERLIN, POTSDAM]);
    assert.deepEqual(foundBy, ['zone', 'address']);
    assert.deepEqual(watch.place, POTSDAM);

    // and switched on again: the town does not go back to the city of the zone
    answer = ADDRESS_ABROAD;
    time.now += ADDRESS_EVERY_MS;
    await watch.refresh();
    assert.deepEqual(watch.place, POTSDAM);
    assert.equal(watch.by, 'address');
    assert.equal(found.length, 2);
  });

  test('a silent address service does not hold the weather up: the city of the zone, and the address is asked again next time', async () => {
    let silent = true;
    const net = service({ address: () => (silent ? unreachable() : ok(ADDRESS)), place: () => ok(GEOCODING), weather: () => ok(FORECAST) });
    const { watch, said, found, time } = watchByItself(net);
    assert.equal(await watch.refresh(), REFRESH_MS);
    assert.deepEqual(net.whom(), ['address', 'name', 'weather']);
    assert.deepEqual(found, [BERLIN]);
    assert.deepEqual(said, [], 'the weather is there: there is nothing to complain of');
    assert.deepEqual(watch.current(time.now), REPORT);

    await watch.refresh();
    assert.deepEqual(net.whom(), ['address', 'weather'], 'asked again at the very next round, not hours later');
    silent = false;
    await watch.refresh();
    assert.deepEqual(net.whom(), ['address', 'weather']);
    assert.deepEqual(found, [BERLIN, POTSDAM]);
    await watch.refresh();
    assert.deepEqual(net.whom(), ['weather'], 'answered: asked again only hours later');
  });

  test('no reply at all is silence: asked again at the next round. A refusal is a reply: not asked again for hours', async () => {
    const silences = [
      unreachable(),
      Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }),
    ];
    for (const reply of silences) {
      const net = service({ address: () => reply, place: () => ok(GEOCODING), weather: () => ok(FORECAST) });
      const { watch, said, found } = watchByItself(net);
      assert.equal(await watch.refresh(), REFRESH_MS);
      assert.deepEqual(found, [BERLIN]);
      assert.deepEqual(said, []);
      await watch.refresh();
      assert.deepEqual(net.whom(), ['address', 'name', 'weather', 'address', 'weather']);
    }

    // The service is there and has nothing for us (too many questions, a fault of its own, an answer
    // that names no city): asking it again every ten minutes would be asking for more of the same.
    const replies = [
      { ok: false, status: 429, json: async () => ({ success: false }) },
      { ok: false, status: 403, json: async () => { throw new SyntaxError('Unexpected token <'); } },
      { ok: false, status: 503, json: async () => ({}) },
      { ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } },
      ok({ success: false, message: 'You have exceeded your monthly limit' }),
      ok({ success: false, message: 'Reserved range' }),
      ok({ ...ADDRESS, country_code: undefined }),
    ];
    for (const reply of replies) {
      const net = service({ address: () => reply, place: () => ok(GEOCODING), weather: () => ok(FORECAST) });
      const { watch, said, found, time } = watchByItself(net);
      assert.equal(await watch.refresh(), REFRESH_MS);
      assert.deepEqual(found, [BERLIN], 'the weather does not wait: the city of the zone');
      for (let round = 0; round < 5; round++) await watch.refresh();
      assert.deepEqual(net.whom(), ['address', 'name', 'weather', 'weather', 'weather', 'weather', 'weather', 'weather']);
      time.now += ADDRESS_EVERY_MS;
      await watch.refresh();
      assert.deepEqual(net.whom(), ['address', 'weather']);
      assert.deepEqual(said, [], 'nothing to tell the person: the town has its weather');
    }

    // a day of refusals: asked as often as when it answers, eight times
    const net = service({ address: () => ({ ok: false, status: 429, json: async () => ({}) }), place: () => ok(GEOCODING), weather: () => ok(FORECAST) });
    const { watch, time } = watchByItself(net);
    for (let passed = 0; passed < 24 * 3600e3; passed += REFRESH_MS) {
      await watch.refresh();
      time.now += REFRESH_MS;
    }
    assert.equal(net.whom().filter(who => who === 'address').length, 8);
  });

  test('the zone names no city the weather service knows: the address may still tell the place, in its time', async () => {
    let answer: typeof ADDRESS | null = null;
    const net = service({ address: () => (answer ? ok(answer) : unreachable()), place: () => ok({ generationtime_ms: 0.05 }), weather: () => ok(FORECAST) });
    const { watch, said, found, time } = watchByItself(net);
    assert.equal(await watch.refresh(), REFRESH_MS, 'not the end: there is another way to find the place');
    assert.deepEqual(net.whom(), ['address', 'name']);
    assert.equal(said.length, 1);
    assert.match(said[0], /Europe\/Berlin.*--city/);
    assert.equal(watch.current(time.now), null);

    // the name is not asked for again; the address is, and for now it is silent
    assert.equal(await watch.refresh(), REFRESH_MS);
    assert.equal(await watch.refresh(), REFRESH_MS);
    assert.deepEqual(net.whom(), ['address', 'address']);
    assert.equal(said.length, 1);

    // it answers: the town has its place and its weather
    answer = ADDRESS;
    assert.equal(await watch.refresh(), REFRESH_MS);
    assert.deepEqual(net.whom(), ['address', 'weather']);
    assert.deepEqual(found, [POTSDAM]);
    assert.deepEqual(watch.current(time.now), REPORT);
    assert.equal(said.length, 1);
  });

  test('a place remembered from an earlier run is kept while nothing better is known, and corrected when the address says otherwise', async () => {
    // remembered by the zone; the address service is silent: no question about names, the place stands
    const quiet = service({ place: () => { throw new Error('the place is known'); }, weather: () => ok(FORECAST) });
    const kept = watchByItself(quiet, { place: BERLIN, by: 'zone' });
    await kept.watch.refresh();
    assert.deepEqual(quiet.whom(), ['address', 'weather']);
    assert.deepEqual(kept.found, []);
    assert.equal(kept.watch.by, 'zone');

    // remembered by the zone; the address names another city of the zone: the town moves there
    const net = service({ address: () => ok(ADDRESS), place: () => { throw new Error('the place is known'); }, weather: () => ok(FORECAST) });
    const moved = watchByItself(net, { place: BERLIN, by: 'zone' });
    await moved.watch.refresh();
    assert.deepEqual(moved.found, [POTSDAM]);
    assert.deepEqual(moved.foundBy, ['address']);

    // remembered by the address; behind a VPN now: it stands
    const vpn = service({ address: () => ok(ADDRESS_ABROAD), place: () => { throw new Error('the place is known'); }, weather: () => ok(FORECAST) });
    const stays = watchByItself(vpn, { place: POTSDAM, by: 'address' });
    await stays.watch.refresh();
    assert.deepEqual(stays.found, []);
    assert.deepEqual(stays.watch.place, POTSDAM);
    assert.equal(stays.watch.by, 'address');
    assert.equal(stays.said.length, 1);
  });

  test('the same place named once more is not a move: nothing is said or written again', async () => {
    // (the service measures a city a little differently from one day to the next)
    // At first the address service is silent, so it is asked again ten minutes later, while the
    // weather known so far is still fresh; and just then the weather service does not answer.
    let answer: typeof ADDRESS | null = null;
    let weatherUp = true;
    const net = service({ address: () => (answer ? ok(answer) : unreachable()), place: () => ok(GEOCODING), weather: () => (weatherUp ? ok(FORECAST) : unreachable()) });
    const { watch, found, time } = watchByItself(net, { place: POTSDAM, by: 'address' });
    await watch.refresh();
    assert.deepEqual(watch.current(time.now), REPORT);
    answer = { ...ADDRESS, latitude: ADDRESS.latitude + 0.03, longitude: ADDRESS.longitude - 0.03 };
    weatherUp = false;
    time.now += REFRESH_MS;
    await watch.refresh();
    assert.deepEqual(net.whom(), ['address', 'weather', 'address', 'weather']);
    assert.deepEqual(found, []);
    assert.deepEqual(watch.place, POTSDAM);
    assert.deepEqual(watch.current(time.now), REPORT, 'the place has not changed: its weather is not thrown away');
    weatherUp = true;
    answer = ADDRESS;

    // The place known by the zone turns out to be the place of the address too: now it is known by
    // the address, which is written down. It is the same place: its weather stays (the address
    // answers only at the second round, when the weather service is silent and the weather is fresh).
    let confirms = false;
    let serviceUp = true;
    const same = service({ address: () => (confirms ? ok(ADDRESS) : unreachable()), place: () => ok(GEOCODING), weather: () => (serviceUp ? ok(FORECAST) : unreachable()) });
    const confirmed = watchByItself(same, { place: POTSDAM, by: 'zone' });
    await confirmed.watch.refresh();
    assert.deepEqual(confirmed.found, []);
    assert.deepEqual(confirmed.watch.current(confirmed.time.now), REPORT);
    confirms = true;
    serviceUp = false;
    confirmed.time.now += REFRESH_MS;
    await confirmed.watch.refresh();
    assert.deepEqual(confirmed.found, [POTSDAM]);
    assert.deepEqual(confirmed.foundBy, ['address']);
    assert.equal(confirmed.watch.by, 'address');
    assert.deepEqual(confirmed.watch.current(confirmed.time.now), REPORT, 'found once more, by another way: the same place, the same weather');

    // another city of the same name, far away, is another place
    answer = { ...ADDRESS, latitude: ADDRESS.latitude + 2 };
    time.now += ADDRESS_EVERY_MS;
    await watch.refresh();
    assert.equal(found.length, 1);
    assert.equal((found as Place[])[0].latitude, 54.4);
  });

  test('when the town moves, the weather of the place it left is not shown as the weather of the new one', async () => {
    // The address service is silent at first: the town stands in the city of the zone and has its
    // weather. Ten minutes later the address answers, and just then the weather service does not:
    // the weather known is fresh, and it is Berlin's.
    let answer: typeof ADDRESS | null = null;
    let weatherUp = true;
    const net = service({ address: () => (answer ? ok(answer) : unreachable()), place: () => ok(GEOCODING), weather: () => (weatherUp ? ok(FORECAST) : unreachable()) });
    const { watch, time } = watchByItself(net);
    await watch.refresh();
    assert.deepEqual(watch.place, BERLIN);
    assert.deepEqual(watch.current(time.now), REPORT);

    answer = ADDRESS;
    weatherUp = false;
    time.now += REFRESH_MS;
    await watch.refresh();
    assert.deepEqual(watch.place, POTSDAM);
    assert.ok(time.now - watch.fetchedAt < STALE_MS, 'the last weather is still fresh: it is not its age that hides it');
    assert.equal(watch.current(time.now), null, 'Berlin\'s weather is not Potsdam\'s');
    weatherUp = true;
    await watch.refresh();
    assert.deepEqual(watch.current(time.now), REPORT);
  });

  test('no city for the zone and no address to believe: said once, the name is not asked for again, the address in its time', async () => {
    const net = service({ address: () => ok(ADDRESS_ABROAD), place: () => ok({ generationtime_ms: 0.05 }), weather: () => { throw new Error('there is no place to ask about'); } });
    const { watch, said, found, time } = watchByItself(net);
    assert.equal(await watch.refresh(), REFRESH_MS);
    assert.deepEqual(found, []);
    assert.equal(said.length, 2);
    assert.match(said[1], /Europe\/Berlin/);
    assert.match(said[1], /--city/);
    assert.deepEqual(net.whom(), ['address', 'name']);
    for (let round = 0; round < 6; round++) assert.equal(await watch.refresh(), REFRESH_MS);
    assert.deepEqual(net.whom(), [], 'nobody is asked anything until the address is due again');
    time.now += ADDRESS_EVERY_MS;
    await watch.refresh();
    assert.deepEqual(net.whom(), ['address']);
    assert.equal(said.length, 2);
    assert.equal(watch.current(time.now), null);
  });

  test('a city the person named that the service does not know ends the asking, whatever the clock', async () => {
    const net = service({ address: () => ok(ADDRESS), place: () => ok({ generationtime_ms: 0.05 }), weather: () => ok(FORECAST) });
    const { watch } = watchOver(net, { city: 'Нигдеград' });
    assert.equal(await watch.refresh(), null);
    assert.deepEqual(net.whom(), ['name']);
  });

  test('the address service, too, is sent nothing about who asks, and is not waited for as long as the weather', async () => {
    const net = service({ address: () => ok(ADDRESS), place: () => ok(GEOCODING), weather: () => ok(FORECAST) });
    const { watch } = watchByItself(net);
    // (how long each question may take is what the signal handed to `fetch` is made with)
    const patience: number[] = [];
    const timeout = AbortSignal.timeout;
    AbortSignal.timeout = ms => {
      patience.push(ms);
      return timeout.call(AbortSignal, ms);
    };
    try {
      await watch.refresh();
    } finally {
      AbortSignal.timeout = timeout;
    }
    assert.equal(net.asked[0].url, ADDRESS_URL);
    for (const { options } of net.asked) {
      assert.deepEqual(Object.keys(options!).sort(), ['headers', 'signal']);
      assert.deepEqual(options!.headers, { accept: 'application/json' });
      assert.ok(options!.signal instanceof AbortSignal);
    }
    assert.equal(patience.length, 2);
    const [forAddress, forWeather] = patience;
    assert.ok(forAddress > 0 && forAddress <= forWeather / 2, `the address is given ${forAddress} ms, the weather ${forWeather} ms`);
  });
});

// ---------------------------------------------------------------------------------------------
// The command line
// ---------------------------------------------------------------------------------------------

describe('the command line of the programs', () => {
  const FLAGS = { '--code': 'value', '--forget': 'switch', ...CITY_FLAGS } as const;

  test('flags are read with their values, in either spelling', () => {
    assert.deepEqual(readFlags([], FLAGS), {});
    assert.deepEqual(readFlags(['--code', 'abc', '--city=Нью-Йорк, США', '--forget'], FLAGS), { '--code': 'abc', '--city': 'Нью-Йорк, США', '--forget': true });
    assert.deepEqual(readFlags(['--city', '  Берлин  '], FLAGS), { '--city': 'Берлин' });
    assert.deepEqual(readFlags(['-f'], FLAGS, { '-f': '--forget' }), { '--forget': true });
    assert.deepEqual(readFlags(['--no-city'], FLAGS), { '--no-city': true });
  });

  test('a mistake is a usage error, not a crash and not a guess', () => {
    for (const argv of [['--city', '--no-city'], ['--city', '--help'], ['--city=-x'], ['--forget=false'], ['--no-city=0'], ['--forget='], ['--unknown'], ['code'], ['--code'], ['--code='], ['--city', '   '], ['--city='], ['-f'], ['--toString'], ['--constructor', 'x'], ['--__proto__']]) {
      assert.throws(() => readFlags(argv, FLAGS), UsageError, argv.join(' '));
    }
  });

  test('--city and --no-city: one or the other', () => {
    assert.deepEqual(cityAsked({}), { city: null, auto: false, forget: false });
    assert.deepEqual(cityAsked({ '--city': 'Берлин' }), { city: 'Берлин', auto: false, forget: false });
    for (const auto of ['auto', 'AUTO', 'авто', 'Авто']) assert.deepEqual(cityAsked({ '--city': auto }), { city: null, auto: true, forget: false }, auto);
    assert.deepEqual(cityAsked({ '--city': 'Автово' }), { city: 'Автово', auto: false, forget: false }, 'a city whose name begins like the word is a city');
    assert.deepEqual(cityAsked({ '--no-city': true }), { city: null, auto: false, forget: true });
    assert.throws(() => cityAsked({ '--city': 'Берлин', '--no-city': true }), UsageError);
  });
});
