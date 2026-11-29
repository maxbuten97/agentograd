// The weather on its way to the picture: checked at the relay (relay/sanitize.ts, relay/hub.ts) and
// turned into the air and the clock of the town on the page (public/js/sim/weather.ts,
// public/js/ui/text.ts, public/js/ui/clockline.ts, public/js/sim/director.ts).

import { describe, test, before } from 'node:test';
import assert from 'node:assert/strict';

import { readWeather } from '../server/forecast.ts';
import { offsetOf } from '../server/zone.ts';
import { cleanWeather, cleanPlace } from '../relay/sanitize.ts';
import { Hub } from '../relay/hub.ts';
import { wire } from '../testkit/wire.ts';
import { BERLIN, FORECAST, REPORT } from '../testkit/weather.ts';
import type { Sky, Weather, Sheet, Activity } from '../types/facts.ts';

// ---------------------------------------------------------------------------------------------
// On the way through the relay
// ---------------------------------------------------------------------------------------------

describe('the weather at the relay', () => {
  test('a genuine report passes unchanged, the moment of the observation included', () => {
    assert.deepEqual(cleanWeather(wire(REPORT)), REPORT);
    assert.deepEqual(cleanWeather(wire(readWeather(FORECAST, BERLIN))), readWeather(FORECAST, BERLIN), 'what a collector makes is what the relay accepts');
    assert.deepEqual(cleanWeather({ ...REPORT, sun: null }), { ...REPORT, sun: null });
  });

  test('how the clock of the place stands is told apart from the sun, and is taken from the sun where a collector says it only there', () => {
    const offsetOf = (raw: unknown) => cleanWeather(raw)!.offsetMin;
    // a place where the sun does not rise today has a clock all the same
    assert.deepEqual(cleanWeather({ ...REPORT, sun: null, offsetMin: 420 }), { ...REPORT, sun: null, offsetMin: 420 });
    // a collector of an earlier version: the clock is said with the sun, or not at all
    const { offsetMin, ...earlier } = REPORT;
    assert.deepEqual(cleanWeather(earlier), REPORT);
    assert.equal(offsetOf({ ...earlier, sun: null }), null);
    assert.equal(offsetOf({ ...earlier, sun: { rise: 9, set: 8, offsetMin: 420 } }), null, 'a sun that is no sun says nothing of the clock either');
    // what is said outright stands, put where a clock can be
    assert.equal(offsetOf({ ...REPORT, offsetMin: -210 }), -210);
    assert.equal(offsetOf({ ...REPORT, offsetMin: 0 }), 0);
    assert.equal(offsetOf({ ...REPORT, offsetMin: 344.6 }), 345);
    assert.equal(offsetOf({ ...REPORT, offsetMin: 5000 }), 840);
    assert.equal(offsetOf({ ...REPORT, offsetMin: -5000 }), -840);
    for (const odd of ['east', null, NaN, [], {}, true]) assert.equal(offsetOf({ ...REPORT, offsetMin: odd }), 60, `${JSON.stringify(odd)}: the sun's then`);
    for (const odd of ['east', null, NaN]) assert.equal(offsetOf({ ...REPORT, sun: null, offsetMin: odd }), null, JSON.stringify(odd));
  });

  test('what is not a report is no weather', () => {
    const junk = [undefined, null, 5, 'rain', [], {}, { ...REPORT, sky: 'hail' }, { ...REPORT, sky: 'constructor' }, { ...REPORT, sky: undefined },
      { ...REPORT, tempC: 'warm' }, { ...REPORT, tempC: null }, { ...REPORT, at: 0 }, { ...REPORT, at: -5 }, { ...REPORT, at: '2026-11-22' }];
    for (const raw of junk) assert.equal(cleanWeather(raw), null, JSON.stringify(raw));
  });

  test('only the documented fields get through: a city sent along is not kept', () => {
    const clean = cleanWeather({ ...REPORT, city: 'Берлин', place: BERLIN, latitude: 52.52, sun: { ...REPORT.sun, timezone: 'Europe/Berlin' }, __proto__: { extra: 1 } })!;
    assert.deepEqual(clean, REPORT);
    assert.deepEqual(Object.keys(clean).sort(), Object.keys(REPORT).sort());
    assert.deepEqual(Object.keys(clean.sun!).sort(), ['offsetMin', 'rise', 'set']);
  });

  test('numbers are put where they can be; a sky nothing falls from has no force, one that falls has some', () => {
    const cleaned = (changes: Record<string, unknown>) => cleanWeather({ ...REPORT, ...changes });
    assert.equal(cleaned({ sky: 'clear', force: 3 })!.force, 0);
    assert.equal(cleaned({ sky: 'fog', force: 2 })!.force, 0);
    assert.equal(cleaned({ sky: 'snow', force: 0 })!.force, 1);
    assert.equal(cleaned({ sky: 'storm', force: undefined })!.force, 1);
    assert.equal(cleaned({ force: 9 })!.force, 3);
    assert.equal(cleaned({ force: 2.4 })!.force, 2);
    assert.equal(cleaned({ tempC: 400 })!.tempC, 60);
    assert.equal(cleaned({ tempC: -400 })!.tempC, -90);
    assert.equal(cleaned({ tempC: 4.6 })!.tempC, 5);
    assert.equal(cleaned({ windKmh: -5 })!.windKmh, 0);
    assert.equal(cleaned({ windKmh: 'gale' })!.windKmh, 0);
    assert.equal(cleaned({ windFrom: 360 })!.windFrom, 0);
    assert.equal(cleaned({ windFrom: 725 })!.windFrom, 0);
    assert.equal(cleaned({ cloud: 250 })!.cloud, 100);
    assert.equal(cleaned({ snowCm: 1e9 })!.snowCm, 1000);
    assert.equal(cleaned({ snowCm: null })!.snowCm, 0);
    assert.equal(cleaned({ south: 'yes' })!.south, false);
    assert.equal(cleaned({ south: true })!.south, true);
    assert.equal(cleaned({ at: 1795351500000.4 })!.at, 1795351500000);
  });

  test('a day that does not begin and end within the day is no day', () => {
    const sunOf = (sun: unknown) => cleanWeather({ ...REPORT, sun })!.sun;
    for (const sun of [undefined, null, 'x', 5, [], {}, { rise: 9, set: 8, offsetMin: 0 }, { rise: 9, set: 9.2, offsetMin: 0 }, { rise: -1, set: 10, offsetMin: 0 },
      { rise: 5, set: 25, offsetMin: 0 }, { rise: 5, set: 20 }, { rise: '5', set: 20, offsetMin: 0 }, { rise: 5, set: 20, offsetMin: 'east' }]) {
      assert.equal(sunOf(sun), null, JSON.stringify(sun));
    }
    assert.deepEqual(sunOf({ rise: 5.123, set: 20.987, offsetMin: 5000 }), { rise: 5, set: 21, offsetMin: 840 });
    assert.deepEqual(sunOf({ rise: 7.26, set: 16.74, offsetMin: 60 }), { rise: 7.5, set: 16.5, offsetMin: 60 }, 'no more exact than a collector sends it');
    assert.deepEqual(sunOf({ rise: 0, set: 24, offsetMin: -720 }), { rise: 0, set: 24, offsetMin: -720 });
  });

  test('the town of a person with several computers has the weather observed last; among equals the choice does not flip', () => {
    const hub = new Hub({ offlineMs: 45e3, keepMs: 3600e3, maxViewersPerUser: 4, maxMachinesPerUser: 4 });
    const T = 1_800_000_000_000;
    const weather = (tempC: number, at: number) => ({ ...REPORT, tempC, at });
    const shown = () => hub.view('anna', T + 100).weather;
    assert.equal(shown(), null);

    hub.accept('anna', 'b-laptop', [], T, { weather: weather(1, 100) });
    assert.equal(shown()!.tempC, 1);
    hub.accept('anna', 'a-desktop', [], T + 1, { weather: weather(2, 100) });
    assert.equal(shown()!.tempC, 2, 'observations of the same moment: the smaller id');
    hub.accept('anna', 'b-laptop', [], T + 2, { weather: weather(1, 100) });
    assert.equal(shown()!.tempC, 2, 'whoever reported last does not matter');
    hub.accept('anna', 'b-laptop', [], T + 3, { weather: weather(7, 200) });
    assert.equal(shown()!.tempC, 7, 'a later observation wins');
    hub.accept('anna', 'c-silent', [], T + 4);
    assert.equal(shown()!.tempC, 7, 'a computer without a city hides nothing');
    hub.accept('anna', 'b-laptop', [], T + 5);
    assert.equal(shown()!.tempC, 2, 'a computer that stopped reporting the weather no longer counts');

    hub.accept('boris', 'pc', [], T + 6);
    assert.equal(hub.view('boris', T + 100).weather, null);
    assert.equal(hub.view('nobody', T + 100).weather, null);
  });

  test('the name of a city is one short line of text, or nothing', () => {
    assert.equal(cleanPlace('Томск'), 'Томск');
    assert.equal(cleanPlace('  Ростов-на-Дону  '), 'Ростов-на-Дону');
    assert.equal(cleanPlace('Нью-Йорк\n\tСША'), 'Нью-Йорк США', 'one line');
    assert.equal(cleanPlace('То\u202Eмск\u200B'), 'Томск', 'marks that turn the text around are taken out');
    assert.equal(cleanPlace('a\u0000b\u0007c'), 'a b c');
    assert.equal(cleanPlace('Ж'.repeat(200)), 'Ж'.repeat(40));
    assert.equal(cleanPlace(`${'Ж'.repeat(39)} и ещё`), 'Ж'.repeat(39), 'a cut does not end in a space');
    assert.equal(cleanPlace(`${'я'.repeat(39)}😀`), 'я'.repeat(39), 'nor in half a character');
    for (const none of [undefined, null, '', '   ', '\n', '\u200B', 5, true, ['Томск'], { name: 'Томск' }, BERLIN]) assert.equal(cleanPlace(none), null, JSON.stringify(none));
  });

  test('the name of the city travels with the weather it is the name of, and with no other', () => {
    const hub = new Hub({ offlineMs: 45e3, keepMs: 3600e3, maxViewersPerUser: 4, maxMachinesPerUser: 4 });
    const T = 1_800_000_000_000;
    const weather = (tempC: number, at: number) => ({ ...REPORT, tempC, at });
    const shown = () => {
      const view = hub.view('anna', T + 100);
      return [view.weather && view.weather.tempC, view.place];
    };
    assert.deepEqual(shown(), [null, null]);

    // a computer that tells its weather and not its city: the town has the weather, and no name
    hub.accept('anna', 'b-laptop', [], T, { weather: weather(1, 100) });
    assert.deepEqual(shown(), [1, null]);
    hub.accept('anna', 'b-laptop', [], T + 1, { weather: weather(1, 100), place: 'Томск' });
    assert.deepEqual(shown(), [1, 'Томск']);

    // another computer, in another city, observed later: its weather, and its name or none: never Tomsk's
    hub.accept('anna', 'a-desktop', [], T + 2, { weather: weather(9, 200) });
    assert.deepEqual(shown(), [9, null]);
    hub.accept('anna', 'a-desktop', [], T + 3, { weather: weather(9, 200), place: 'Сочи' });
    assert.deepEqual(shown(), [9, 'Сочи']);

    // a name without a weather is the name of nothing
    hub.accept('anna', 'a-desktop', [], T + 4, { place: 'Сочи' });
    assert.deepEqual(shown(), [1, 'Томск']);
    hub.accept('anna', 'b-laptop', [], T + 5, { place: 'Томск' });
    assert.deepEqual(shown(), [null, null]);

    // nobody else sees it
    hub.accept('anna', 'b-laptop', [], T + 6, { weather: weather(1, 300), place: 'Томск' });
    hub.accept('boris', 'pc', [], T + 7, { weather: weather(20, 300) });
    assert.deepEqual([hub.view('boris', T + 100).weather!.tempC, hub.view('boris', T + 100).place], [20, null]);
    assert.equal(hub.view('nobody', T + 100).place, null);
  });
});

// ---------------------------------------------------------------------------------------------
// The air of the town (the page)
// ---------------------------------------------------------------------------------------------

describe('the air of the town', () => {
  let air: typeof import('../public/js/sim/weather.ts');
  let text: typeof import('../public/js/ui/text.ts');
  let config: typeof import('../public/js/config.ts');
  let fall: typeof import('../public/js/world/weather.ts');
  let machines: typeof import('../public/js/gfx/machines.ts');
  let demo: typeof import('../public/js/data/demo.ts');

  before(async () => {
    [air, text, config, fall, machines, demo] = await Promise.all([
      import('../public/js/sim/weather.ts'), import('../public/js/ui/text.ts'), import('../public/js/config.ts'), import('../public/js/world/weather.ts'),
      import('../public/js/gfx/machines.ts'), import('../public/js/data/demo.ts'),
    ]);
  });

  const day = (month: number) => new Date(2026, month, 15, 12);
  const JULY = day(6);
  const JANUARY = day(0);
  const AIR_KEYS = ['cloud', 'fall', 'force', 'from', 'gloom', 'season', 'sky', 'snow', 'tempC', 'thunder', 'wind'];

  test('the season follows the calendar, the other way round south of the equator', () => {
    const north = ['winter', 'winter', 'spring', 'spring', 'spring', 'summer', 'summer', 'summer', 'autumn', 'autumn', 'autumn', 'winter'];
    const turned = { winter: 'summer', spring: 'autumn', summer: 'winter', autumn: 'spring' };
    north.forEach((season, month) => {
      assert.equal(air.seasonOf(day(month)), season, `month ${month + 1}`);
      assert.equal(air.seasonOf(day(month), false), season);
      assert.equal(air.seasonOf(day(month), true), turned[season as keyof typeof turned],`month ${month + 1}, south`);
    });
    assert.equal(air.seasonOf(new Date(2026, 1, 28, 23, 59)), 'winter');
    assert.equal(air.seasonOf(new Date(2026, 2, 1, 0, 0)), 'spring');
  });

  test('when nothing is known the day is fair, and snow lies where the calendar says winter', () => {
    assert.deepEqual(air.airOf(null, JULY), { sky: 'clear', force: 0, fall: null, thunder: false, cloud: 0.25, gloom: 0, wind: 0, snow: false, season: 'summer', tempC: null, from: 'calendar' });
    assert.deepEqual(air.airOf(null, JANUARY), { ...air.airOf(null, JULY), snow: true, season: 'winter' });
  });

  test('a report becomes the air: what falls, how dark it is, where the wind blows, whether snow lies', () => {
    const rain = air.airOf({ ...REPORT, sky: 'rain', force: 2, cloud: 40, windKmh: 45, windFrom: 270, tempC: 5 }, JULY);
    assert.deepEqual({ ...rain, wind: 0, gloom: 0 }, { sky: 'rain', force: 2, fall: 'rain', thunder: false, cloud: 0.7, gloom: 0, wind: 0, snow: false, season: 'summer', tempC: 5, from: 'report' });
    assert.ok(Math.abs(rain.wind - 1) < 1e-9, 'a west wind at full strength blows to the right');
    assert.ok(Math.abs(rain.gloom - 0.6) < 1e-9);

    const windOf = (windKmh: number, windFrom: number) => air.airOf({ ...REPORT, windKmh, windFrom }, JULY).wind;
    assert.ok(Math.abs(windOf(45, 90) + 1) < 1e-9, 'an east wind blows to the left');
    assert.ok(Math.abs(windOf(45, 0)) < 1e-9, 'a north wind blows neither way across the picture');
    assert.ok(Math.abs(windOf(200, 270) - 1) < 1e-9, 'no harder than the picture can show');
    assert.ok(Math.abs(windOf(0, 270)) < 1e-9);

    const storm = air.airOf({ ...REPORT, sky: 'storm', force: 3 }, JULY);
    assert.deepEqual([storm.fall, storm.thunder, storm.force], ['rain', true, 3]);
    assert.ok(storm.gloom > rain.gloom && storm.gloom <= 0.9);
    const snow = air.airOf({ ...REPORT, sky: 'snow', force: 1 }, JULY);
    assert.deepEqual([snow.fall, snow.thunder], ['snow', false]);
    const clear = air.airOf({ ...REPORT, sky: 'clear', force: 0, cloud: 12 }, JULY);
    assert.deepEqual([clear.fall, clear.force, clear.cloud, clear.gloom], [null, 0, 0.12, 0]);
    // a sky that falls falls at least a little, whatever the report says
    assert.equal(air.airOf({ ...REPORT, sky: 'rain', force: 0 }, JULY).force, 1);
    assert.equal(air.airOf({ ...REPORT, sky: 'fog', force: 3 }, JULY).force, 0);
  });

  test('where the weather is known, the snow on the ground is the real one, not the calendar\'s', () => {
    assert.equal(air.airOf({ ...REPORT, snowCm: 0 }, JANUARY).snow, false);
    assert.equal(air.airOf({ ...REPORT, snowCm: 3 }, JULY).snow, true);
    assert.equal(air.airOf({ ...REPORT, south: true }, JANUARY).season, 'summer');
  });

  test('the weather is the report\'s or the calendar\'s guess: there is no third, and nothing to pick it by', () => {
    assert.equal((air as Record<string, unknown>).WEATHER_CHOICES, undefined, 'no list of skies to choose from');
    assert.equal(air.airOf.length, 2, 'the air is made of a report and a date, and of nothing else');
    // whatever else is handed over, the air is the report's
    assert.deepEqual((air.airOf as (...args: unknown[]) => unknown)(REPORT, JULY, 'fog'), air.airOf(REPORT, JULY));
    assert.deepEqual((air.airOf as (...args: unknown[]) => unknown)(null, JULY, 'snow'), air.airOf(null, JULY));

    for (const sky of air.SKIES) {
      for (const force of [0, 1, 2, 3]) {
        const made = air.airOf({ ...REPORT, sky, force }, JULY);
        assert.deepEqual(Object.keys(made).sort(), AIR_KEYS, sky);
        assert.equal(made.sky, sky);
        assert.equal(made.from, 'report');
        assert.equal(made.tempC, REPORT.tempC);
        assert.equal(made.force > 0, made.fall !== null, sky);
        assert.ok(made.cloud >= 0 && made.cloud <= 1 && made.gloom >= 0 && made.gloom <= 1 && Math.abs(made.wind) <= 1, sky);
      }
    }
  });

  test('the clock of the town is the clock of its city, wherever the device is; without a report it is the device\'s', () => {
    // a city seven hours ahead of UTC (Tomsk), at 17:30 UTC of Monday 23 November 2026: half past midnight on Tuesday
    const there = (offsetMin: number) => ({ ...REPORT, sun: { rise: 9, set: 17.5, offsetMin }, offsetMin });
    const now = Date.UTC(2026, 10, 23, 17, 30, 59);
    const device = new Date(2026, 10, 23, 3, 4, 5);
    assert.deepEqual(air.townClock(there(420), now, device), { weekday: 2, hour: 0, minute: 30, ofCity: true });
    // the same moment seen from a city five hours behind UTC: still Monday, at noon
    assert.deepEqual(air.townClock(there(-300), now, device), { weekday: 1, hour: 12, minute: 30, ofCity: true });
    // half-hour and quarter-hour offsets (India, Nepal)
    assert.deepEqual(air.townClock(there(330), now, device), { weekday: 1, hour: 23, minute: 0, ofCity: true });
    assert.deepEqual(air.townClock(there(345), now, device), { weekday: 1, hour: 23, minute: 15, ofCity: true });
    // the day turns at midnight there, not here
    const at = (hour: number, minute: number) => air.townClock(there(420), Date.UTC(2026, 10, 23, hour, minute), device);
    assert.deepEqual(at(16, 59), { weekday: 1, hour: 23, minute: 59, ofCity: true });
    assert.deepEqual(at(17, 0), { weekday: 2, hour: 0, minute: 0, ofCity: true });
    // every day of a week, and a moment before 1970 for good measure
    for (let day = 0; day < 7; day++) {
      const then = Date.UTC(2026, 10, 22 + day, 12);
      assert.equal(air.townClock(there(0), then, device).weekday, new Date(then).getUTCDay(), `day ${day}`);
    }
    assert.equal(air.townClock(there(0), Date.UTC(1969, 11, 31, 23, 59), device).weekday, 3);

    // where the sun does not rise today (a polar night) the city has its clock all the same
    assert.deepEqual(air.townClock({ ...REPORT, sun: null, offsetMin: 420 }, now, device), { weekday: 2, hour: 0, minute: 30, ofCity: true });

    // no report, or a report that does not say how the clock of the place stands: the clock of the device,
    // and it is said to be the device's (the name of the city does not stand beside it)
    const own = { weekday: device.getDay(), hour: 3, minute: 4, ofCity: false };
    assert.deepEqual(air.townClock(null, now, device), own);
    assert.deepEqual(air.townClock({ ...REPORT, sun: null, offsetMin: null }, now, device), own);
    assert.deepEqual(air.townClock({ ...REPORT, offsetMin: undefined as never }, now, device), own);

    // the sky and the clock agree on the hour
    const shown = air.townClock(there(420), now, device);
    const hour = shown.hour + shown.minute / 60;
    assert.ok(Math.abs(air.skyHour({ sun: { rise: 0, set: 24, offsetMin: 420 } } as Weather, now, 99) - (config.DAYLIGHT.sunrise + (hour / 24) * (config.DAYLIGHT.sunset - config.DAYLIGHT.sunrise))) < 0.02);
  });

  test('the clock in words', () => {
    assert.equal(text.clockText({ weekday: 1, hour: 21, minute: 22 }), 'ПН 21:22');
    assert.equal(text.clockText({ weekday: 0, hour: 0, minute: 5 }), 'ВС 00:05');
    assert.equal(text.clockText({ weekday: 6, hour: 9, minute: 0 }), 'СБ 09:00');
    assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map(weekday => text.clockText({ weekday, hour: 1, minute: 1 }).slice(0, 2)), ['ВС', 'ПН', 'ВТ', 'СР', 'ЧТ', 'ПТ', 'СБ']);
  });

  test('the sun of the town rises and sets with the real one, wherever the device is', () => {
    const { sunrise, sunset } = config.DAYLIGHT;
    const sun = { rise: 8, set: 16, offsetMin: 180 }; // a place three hours ahead of UTC
    /** the moment the clock of that place shows `hour` */
    const at = (hour: number) => Date.UTC(2026, 10, 22) + (hour - 3) * 3600e3;
    const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} is not ${expected}`);
    const hourAt = (hour: number) => air.skyHour({ sun } as Weather, at(hour), 99);

    near(hourAt(8), sunrise);
    near(hourAt(12), (sunrise + sunset) / 2);
    near(hourAt(16), sunset);
    near(hourAt(0), (sunset + (24 - (sunset - sunrise)) / 2) % 24);
    near(hourAt(7.999), sunrise - 0.001 * ((24 - (sunset - sunrise)) / 16));
    // through a whole day the town's hour only goes forward
    let previous = hourAt(8);
    for (let hour = 8.25; hour < 32; hour += 0.25) {
      const now = hourAt(hour % 24);
      assert.ok((now - previous + 24) % 24 > 0 && (now - previous + 24) % 24 < 2, `at ${hour % 24}: ${previous} -> ${now}`);
      previous = now;
    }
    for (let hour = 0; hour < 24; hour += 0.5) assert.ok(hourAt(hour) >= 0 && hourAt(hour) < 24);
  });

  test('a report is the weather only for a while after it was observed', () => {
    const fresh = config.WEATHER_FRESH_MS;
    assert.equal(air.freshReport(REPORT, REPORT.at), REPORT);
    assert.equal(air.freshReport(REPORT, REPORT.at + fresh), REPORT);
    assert.equal(air.freshReport(REPORT, REPORT.at + fresh + 1), null, 'what a stopped stream left behind');
    assert.equal(air.freshReport(REPORT, REPORT.at - 60e3), REPORT, 'a clock a little behind the weather service');
    for (const none of [null, undefined]) assert.equal(air.freshReport(none, REPORT.at), null);
    assert.ok(fresh > 2 * 3600e3, 'longer than the server itself keeps a report for');
  });

  test('without the real sun the sky follows the clock of the device', () => {
    assert.equal(air.skyHour(null, 1795351500000, 13.5), 13.5);
    assert.equal(air.skyHour({ ...REPORT, sun: null }, 1795351500000, 21), 21);
  });

  test('the weather in words', () => {
    assert.equal(text.degrees(3), '+3°');
    assert.equal(text.degrees(-12), '−12°');
    assert.equal(text.degrees(0), '0°');
    const lineOf = (report: Weather | null) => text.weatherLine(air.airOf(report, JULY));
    const wordOf = (report: Weather | null) => text.skyWord(air.airOf(report, JULY));
    assert.equal(lineOf({ ...REPORT, sky: 'rain', force: 1, tempC: 5 }), '+5° ДОЖДИК');
    assert.equal(lineOf({ ...REPORT, sky: 'rain', force: 2, tempC: 5 }), '+5° ДОЖДЬ');
    assert.equal(lineOf({ ...REPORT, sky: 'rain', force: 3, tempC: 18 }), '+18° ЛИВЕНЬ');
    assert.equal(lineOf({ ...REPORT, sky: 'snow', force: 1, tempC: -1 }), '−1° СНЕЖОК');
    assert.equal(lineOf({ ...REPORT, sky: 'snow', force: 3, tempC: -12 }), '−12° СНЕГОПАД');
    assert.equal(lineOf({ ...REPORT, sky: 'storm', force: 3, tempC: 21 }), '+21° ГРОЗА');
    assert.equal(lineOf({ ...REPORT, sky: 'fog', force: 0, tempC: 0 }), '0° ТУМАН');
    assert.equal(lineOf({ ...REPORT, sky: 'clear', force: 0, tempC: 30 }), '+30° ЯСНО');
    // the word about the sky alone, as it stands at the roadside: the degrees stand by the clock
    assert.equal(wordOf({ ...REPORT, sky: 'overcast', force: 0, tempC: 3 }), 'ПАСМУРНО');
    assert.equal(wordOf({ ...REPORT, sky: 'snow', force: 3, tempC: -12 }), 'СНЕГОПАД');
    assert.equal(wordOf({ ...REPORT, sky: 'rain', force: 1 }), 'ДОЖДИК');
    assert.equal(wordOf({ ...REPORT, sky: 'storm', force: 3 }), 'ГРОЗА');
    assert.equal(wordOf(null), 'ЯСНО');
    assert.equal(lineOf(null), 'ЯСНО', 'no temperature where the weather is a guess');
    for (const sky of air.SKIES) {
      assert.match(text.skyName(sky), /^[А-ЯЁ]+$/, sky);
      for (const force of [0, 1, 2, 3]) assert.match(wordOf({ ...REPORT, sky, force }), /^[А-ЯЁ]+$/, `${sky} ${force}`);
    }
    for (const odd of ['hail', 'constructor', undefined, '']) assert.equal(text.skyName(odd!), '');
  });

  test('the roof sign tells of the weather turning, and of nothing less', () => {
    const of = (sky: Sky, force = 2) => air.airOf({ ...REPORT, sky, force }, JULY);
    const news = (before: Sky, after: Sky) => text.weatherNews(of(before), of(after));
    assert.equal(news('clear', 'rain'), 'ПОШЁЛ ДОЖДЬ');
    assert.equal(news('overcast', 'snow'), 'ПОШЁЛ СНЕГ');
    assert.equal(news('snow', 'rain'), 'ПОШЁЛ ДОЖДЬ');
    assert.equal(news('rain', 'storm'), 'ГРОЗА!');
    assert.equal(news('clear', 'storm'), 'ГРОЗА!');
    assert.equal(news('storm', 'rain'), null, 'the thunder is over, the rain goes on');
    assert.equal(news('rain', 'overcast'), 'ДОЖДЬ УТИХ');
    assert.equal(news('storm', 'clear'), 'ДОЖДЬ УТИХ');
    assert.equal(news('snow', 'cloudy'), 'СНЕГ УТИХ');
    assert.equal(news('cloudy', 'fog'), 'ТУМАН');
    assert.equal(news('fog', 'clear'), 'ПРОЯСНИЛОСЬ');
    assert.equal(news('overcast', 'clear'), 'ПРОЯСНИЛОСЬ');
    for (const same of air.SKIES) assert.equal(news(same, same), null, same);
    assert.equal(news('clear', 'cloudy'), null);
    assert.equal(news('cloudy', 'overcast'), null);
    // a harder rain is the same rain
    assert.equal(text.weatherNews(of('rain', 1), of('rain', 3)), null);
  });

  test('a stroke of lightning: two flashes with the bolt in them, then an afterglow that dies away', () => {
    const { flashAt, STRIKE_SECONDS } = fall;
    assert.deepEqual(flashAt(0), { level: 1, bolt: true });
    assert.equal(flashAt(0.1).bolt, false);
    assert.ok(flashAt(0.1).level < 0.5);
    assert.equal(flashAt(0.2).bolt, true);
    assert.equal(flashAt(STRIKE_SECONDS).level, 0);
    assert.equal(flashAt(STRIKE_SECONDS + 5).level, 0);
    let previous = 1;
    for (let age = 0.24; age <= STRIKE_SECONDS; age += 0.02) {
      const { level, bolt } = flashAt(age);
      assert.equal(bolt, false);
      assert.ok(level <= previous && level >= 0, `at ${age}`);
      previous = level;
    }
  });

  test('the machines show the weather each in its own way', () => {
    const { sega, dendy } = machines.MACHINES;
    assert.deepEqual(sega.weather, { planes: 2, splashes: true, dims: true });
    assert.deepEqual(dendy.weather, { planes: 1, splashes: false, dims: false });
  });

  test('the weather the demo invents has the shape of a real report, with snow only in the months of snow', () => {
    for (const [month, falls] of [[0, ['snow']], [6, ['rain', 'storm']], [10, ['rain', 'storm']]] as Array<[number, string[]]>) {
      const start = new Date(2026, month, 15, 12).getTime();
      const source = new demo.DemoSource(start);
      const seen = new Set<string>();
      for (let second = 0; second < 240; second += 12) {
        source.read(start + second * 1000);
        const { weather } = source.meta;
        assert.deepEqual(cleanWeather(wire(weather)), weather, `month ${month + 1}, second ${second}`);
        seen.add(weather!.sky);
        assert.equal(weather!.snowCm > 0, month === 0);
        assert.equal(weather!.tempC < 0, month === 0, `${weather!.tempC}° in month ${month + 1}`);
      }
      const fallen = [...seen].filter(sky => ['rain', 'snow', 'storm'].includes(sky)).sort();
      assert.deepEqual(fallen, falls, `month ${month + 1}`);
      assert.ok(seen.has('clear') && seen.has('fog') && seen.has('cloudy') && seen.has('overcast'));
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Where and when the town is: the line beside the buttons
// ---------------------------------------------------------------------------------------------

describe('the clock, the city and the degrees at the top of the screen', () => {
  let clockLine: typeof import('../public/js/ui/clockline.ts').clockLine;
  let lineWidth: (parts: Array<{ text: string; }>) => number;
  let PART_GAP: number;
  let font: typeof import('../public/js/gfx/font.ts');

  before(async () => {
    const [line, fontModule] = await Promise.all([import('../public/js/ui/clockline.ts'), import('../public/js/gfx/font.ts')]);
    ({ clockLine, lineWidth, PART_GAP } = line);
    font = fontModule;
  });

  const MONDAY = { weekday: 1, hour: 21, minute: 22 };
  const textsOf = (line: ReturnType<typeof clockLine>) => line.parts.map(part => part.text);
  const kindsOf = (line: ReturnType<typeof clockLine>) => line.parts.map(part => part.kind);

  test('the day and the time, the city in brackets, the degrees: in that order, each only when it is known', () => {
    const whole = clockLine({ clock: MONDAY, place: 'Томск', tempC: 3 }, 400, 400);
    assert.deepEqual(textsOf(whole), ['ПН 21:22', '(Томск)', '+3°']);
    assert.deepEqual(kindsOf(whole), ['clock', 'place', 'temp']);
    assert.deepEqual(textsOf(clockLine({ clock: MONDAY, place: null, tempC: -12 }, 400, 400)), ['ПН 21:22', '−12°'], 'a town that does not tell its city');
    assert.deepEqual(textsOf(clockLine({ clock: MONDAY, place: 'Томск', tempC: null }, 400, 400)), ['ПН 21:22', '(Томск)'], 'the weather service is silent');
    assert.deepEqual(textsOf(clockLine({ clock: MONDAY, place: null, tempC: null }, 400, 400)), ['ПН 21:22']);
    assert.deepEqual(textsOf(clockLine({ clock: MONDAY, place: null, tempC: 0 }, 400, 400)), ['ПН 21:22', '0°'], 'zero degrees is a temperature');
  });

  test('beside the buttons when there is room, with the name of the town before it when there is more', () => {
    const town = { clock: MONDAY, place: 'Томск', tempC: 3 };
    const width = lineWidth(clockLine(town, 400, 400).parts);
    assert.equal(width, font.textWidth('ПН 21:22') + font.textWidth('(Томск)') + font.textWidth('+3°') + 2 * PART_GAP);
    const titled = font.textWidth('АГЕНТОГРАД') + PART_GAP + 2 + width;

    assert.deepEqual([clockLine(town, titled, 400).own, clockLine(town, titled, 400).title], [false, 'АГЕНТОГРАД']);
    assert.deepEqual([clockLine(town, titled - 1, 400).own, clockLine(town, titled - 1, 400).title], [false, null]);
    assert.deepEqual([clockLine(town, width, 400).own, clockLine(town, width, 400).title], [false, null]);
    // one pixel short: a row of its own, where all of it fits
    const below = clockLine(town, width - 1, 400);
    assert.deepEqual([below.own, below.title], [true, null]);
    assert.deepEqual(textsOf(below), ['ПН 21:22', '(Томск)', '+3°']);
    assert.equal(clockLine(town, -20, 400).own, true, 'buttons from edge to edge');
  });

  test('on a screen too narrow even for a row of its own, the name of the city gives way: cut first, then left out', () => {
    const town = { clock: MONDAY, place: 'Франкфурт-на-Майне', tempC: -3 };
    const full = lineWidth(clockLine(town, 0, 1000).parts);
    assert.deepEqual(textsOf(clockLine(town, 0, full)), ['ПН 21:22', '(Франкфурт-на-Майне)', '−3°']);

    for (let whole = full - 1; whole >= 60; whole -= 7) {
      const line = clockLine(town, 0, whole);
      assert.ok(lineWidth(line.parts) <= whole, `${whole} px: ${textsOf(line).join(' ')} is ${lineWidth(line.parts)} px`);
      assert.deepEqual([line.parts[0].text, line.parts.at(-1)!.text], ['ПН 21:22', '−3°'], 'the clock and the degrees are never cut');
      const place = line.parts.find(part => part.kind === 'place');
      if (place) assert.match(place.text, /^\(Ф[^()]*…\)$/, `${whole} px: ${place.text}`);
    }
    assert.deepEqual(kindsOf(clockLine(town, 0, 150)), ['clock', 'place', 'temp']);
    assert.deepEqual(kindsOf(clockLine(town, 0, 80)), ['clock', 'temp'], 'no room for a name worth reading');
    // a phone at its narrowest still has the clock and the degrees
    assert.ok(lineWidth(clockLine(town, 0, 172).parts) <= 172);
  });
});

// ---------------------------------------------------------------------------------------------
// The town in the weather (the director)
// ---------------------------------------------------------------------------------------------

describe('the town in the weather', () => {
  let Director: typeof import('../public/js/sim/director.ts').Director;
  let air: typeof import('../public/js/sim/weather.ts');
  let map: typeof import('../public/js/world/map.ts');
  let tiers: import('../public/js/config.ts').Tiers;
  let text: typeof import('../public/js/ui/text.ts');

  before(async () => {
    const [director, weather, mapModule, config, textModule] = await Promise.all([
      import('../public/js/sim/director.ts'), import('../public/js/sim/weather.ts'), import('../public/js/world/map.ts'), import('../public/js/config.ts'), import('../public/js/ui/text.ts'),
    ]);
    Director = director.Director;
    air = weather;
    map = mapModule;
    tiers = config.TIERS.demo;
    text = textModule;
  });

  const NOW = 1_800_000_000_000;
  const JULY = new Date(2026, 6, 15, 12);
  /** The air of a town whose city reports this sky. */
  const skyOfTown = (sky: Sky) => air.airOf({ ...REPORT, sky, force: 2, snowCm: 0 }, JULY);
  /** Fact sheets of sessions whose turn ended long enough ago to be out in town. */
  const idlers = (count: number) => Array.from({ length: count }, (_, i) => ({
    id: `session-${i}`, role: 'main', parentId: null, phase: 'done', ended: 'completed', endId: `end-${i}`, project: 'shop',
    lastEventAt: NOW - (tiers.breakMs + tiers.leisureMs) / 2, turnStartedAt: null, pending: [] as Activity[], recent: [] as Activity[], turn: { calls: 0, failed: 0, files: 0 },
  } as Sheet));
  type Town = InstanceType<typeof Director>;
  const cast = (director: Town) => [...director.actors.values()].sort((a, b) => a.slot - b.slot);
  const spotsOf = (director: Town) => cast(director).map(actor => actor.spot);
  const allDifferent = (spots: Array<{ id: string }>) => new Set(spots.map(spot => spot.id)).size === spots.length;

  /** A town in fair weather with `count` idlers seated on the first `count` places of the town: three in the open, the rest under roofs. */
  function seated(count: number) {
    const director = new Director(tiers);
    director.setAir(skyOfTown('clear'));
    director.cast(idlers(count), NOW);
    const places = map.spotsIn('town');
    cast(director).forEach((actor, i) => actor.placeAt(places[i]));
    return director;
  }

  test('the places of the town: the bench and the fountain are in the open, the café and the arcade under a roof', () => {
    const places = map.spotsIn('town');
    assert.deepEqual(places.map(spot => [spot.act, map.isOpenAir(spot)]), [
      ['bench', true], ['bench', true], ['fountain', true], ['cafe', false], ['cafe', false], ['cafe', false], ['cafe', false], ['arcade', false], ['arcade', false], ['arcade', false],
    ]);
    assert.ok(map.spotsIn('comms').every(map.isOpenAir), 'the roof of the office is in the open');
    for (const zone of ['desk', 'lounge', 'home', 'bed', 'server', 'botbay']) assert.ok(!map.spotsIn(zone).some(map.isOpenAir), zone);
  });

  test('rain sends whoever sits in the open under a roof; whoever sits under one stays', () => {
    const director = seated(5);
    const before = spotsOf(director);
    assert.deepEqual(before.map(map.isOpenAir), [true, true, true, false, false]);

    director.setAir(skyOfTown('rain'));
    director.cast(idlers(5), NOW + 200);
    const after = spotsOf(director);
    assert.ok(after.every(spot => spot.zone === 'town' && !map.isOpenAir(spot)), after.map(spot => spot.id).join(' '));
    assert.ok(allDifferent(after));
    assert.deepEqual(after.slice(3), before.slice(3));
    // they are on their way, not there yet
    assert.deepEqual(cast(director).map(actor => actor.arrived), [false, false, false, true, true]);

    // the rain goes on: nobody is sent anywhere again
    director.cast(idlers(5), NOW + 400);
    assert.deepEqual(spotsOf(director), after);
  });

  test('snow does the same; a fog and an overcast sky send nobody anywhere', () => {
    for (const [sky, moved] of [['snow', true], ['storm', true], ['fog', false], ['overcast', false], ['cloudy', false]] as Array<[Sky, boolean]>) {
      const director = seated(3);
      director.setAir(skyOfTown(sky));
      director.cast(idlers(3), NOW + 200);
      assert.equal(spotsOf(director).every(spot => !map.isOpenAir(spot)), moved, sky);
    }
  });

  test('with every roof taken, the rest stay where they are: no two on one seat', () => {
    const director = seated(8); // three in the open, five under roofs: two roofs are free
    const before = spotsOf(director);
    director.setAir(skyOfTown('rain'));
    director.cast(idlers(8), NOW + 200);
    const after = spotsOf(director);
    assert.ok(allDifferent(after), after.map(spot => spot.id).join(' '));
    const wet = after.filter(map.isOpenAir);
    assert.equal(wet.length, 1);
    assert.ok(before.includes(wet[0]), 'whoever found no roof kept the old place');
    assert.equal(after.filter(spot => !map.isOpenAir(spot)).length, 7);
  });

  test('whoever comes to town in the rain takes a roof; in fair weather the open places are used', () => {
    const rainy = new Director(tiers);
    rainy.setAir(skyOfTown('rain'));
    rainy.cast(idlers(7), NOW);
    assert.ok(spotsOf(rainy).every(spot => spot.zone === 'town' && !map.isOpenAir(spot)));
    assert.ok(allDifferent(spotsOf(rainy)));

    const fair = new Director(tiers);
    fair.setAir(skyOfTown('clear'));
    fair.cast(idlers(8), NOW);
    assert.ok(allDifferent(spotsOf(fair)));
    assert.ok(spotsOf(fair).some(map.isOpenAir), 'eight people, seven roofs');
  });

  test('when its time comes, an idler under a roof moves to another roof, never out into the rain', () => {
    const director = seated(5);
    director.setAir(skyOfTown('rain'));
    director.cast(idlers(5), NOW + 200);
    for (let step = 1; step <= 40; step++) {
      director.cast(idlers(5), NOW + step * tiers.wanderMs[1]);
      const spots = spotsOf(director);
      assert.ok(spots.every(spot => !map.isOpenAir(spot)), `step ${step}: ${spots.map(spot => spot.id).join(' ')}`);
      assert.ok(allDifferent(spots), `step ${step}`);
    }
  });

  test('the roof sign: the weather the town opens with is not news, a turn of it is, once', () => {
    const director = new Director(tiers);
    director.setAir(skyOfTown('clear'));
    assert.equal(director.sign.headline, null);
    director.setAir(skyOfTown('rain'));
    assert.equal(director.sign.headline!.text, 'ПОШЁЛ ДОЖДЬ');
    const { until } = director.sign.headline!;
    director.update(1);
    director.setAir(skyOfTown('rain'));
    assert.equal(director.sign.headline!.until, until, 'the same rain is not announced again');
    assert.equal(director.scene.headline, 'ПОШЁЛ ДОЖДЬ');
    director.update(10);
    assert.equal(director.scene.headline, null);
  });

  test('finding out what the weather is, or losing sight of it, is not a turn of the weather', () => {
    const rain = air.airOf({ ...REPORT, sky: 'rain', force: 2 }, JULY);
    const guess = air.airOf(null, JULY);
    assert.deepEqual([rain.from, guess.from], ['report', 'calendar']);

    // the page opens while it rains: first nothing is known, then the report comes
    const opening = new Director(tiers);
    opening.setAir(guess);
    opening.setAir(rain);
    assert.equal(opening.sign.headline, null);
    // the report is lost (the service is silent, the computer sleeps): the rain has not stopped for that
    opening.setAir(guess);
    assert.equal(opening.sign.headline, null);
    opening.setAir(rain);
    assert.equal(opening.sign.headline, null);

    // a turn of the real weather is news
    opening.setAir(air.airOf({ ...REPORT, sky: 'clear', force: 0 }, JULY));
    assert.equal(opening.sign.headline!.text, 'ДОЖДЬ УТИХ');
    opening.setAir(skyOfTown('storm'));
    assert.equal(opening.sign.headline!.text, 'ГРОЗА!');
    opening.setAir(air.airOf({ ...REPORT, sky: 'clear', force: 0 }, JULY));
    assert.equal(opening.sign.headline!.text, 'ДОЖДЬ УТИХ');
  });

  test('nobody is ever sent to a place somebody has: a full house, a full room', () => {
    // eight idlers at home, where there are eight places: for hours each moves only to a free one, or stays
    const home = new Director(tiers);
    home.setAir(skyOfTown('clear'));
    const atHome = (count: number) => idlers(count).map(fact => ({ ...fact, lastEventAt: NOW - (tiers.leisureMs + tiers.sleepMs) / 2 }));
    for (let step = 0; step <= 60; step++) {
      const now = NOW + step * tiers.wanderMs[1];
      home.cast(atHome(8).map(fact => ({ ...fact, lastEventAt: fact.lastEventAt + step * tiers.wanderMs[1] })), now);
      const spots = spotsOf(home);
      assert.ok(spots.every(spot => spot.zone === 'home'), `step ${step}: ${spots.map(spot => spot.id).join(' ')}`);
      assert.ok(allDifferent(spots), `step ${step}: ${spots.map(spot => spot.id).join(' ')}`);
    }

    // three agents wait for their helpers, and there are two places by the robots: the third works from its desk
    const office = new Director(tiers);
    office.setAir(skyOfTown('clear'));
    const delegating = Array.from({ length: 3 }, (_, i): Sheet => {
      const waited: Activity = { id: `d${i}`, kind: 'delegate', tool: 'Agent', detail: null, detailType: null, at: NOW - 60e3, failed: false };
      return { ...idlers(3)[i], phase: 'tool', ended: null, endId: null, lastEventAt: NOW - 1000, turnStartedAt: NOW - 120e3, pending: [waited], recent: [waited] };
    });
    office.cast(delegating, NOW);
    office.cast(delegating, NOW + 200);
    const places = spotsOf(office);
    assert.ok(allDifferent(places), places.map(spot => spot.id).join(' '));
    assert.deepEqual(places.map(spot => spot.zone).sort(), ['desk', 'dispatch', 'dispatch']);
    office.cast(delegating, NOW + 400);
    assert.deepEqual(spotsOf(office), places, 'and nobody keeps changing places');
  });

  test('what drifts in the wind is carried on by it, never thrown: the drift adds up as the wind blows', () => {
    const director = new Director(tiers);
    assert.equal(director.windRun, 0);
    director.update(1);
    assert.equal(director.windRun, 0, 'no weather known, no wind');
    director.setAir({ ...skyOfTown('snow'), wind: 0.5 });
    for (let i = 0; i < 10; i++) director.update(0.1);
    assert.ok(Math.abs(director.windRun - 0.5) < 1e-9);
    // the wind turns: what has drifted stays drifted
    director.setAir({ ...skyOfTown('snow'), wind: -1 });
    assert.ok(Math.abs(director.windRun - 0.5) < 1e-9);
    director.update(0.25);
    assert.ok(Math.abs(director.windRun - 0.25) < 1e-9);
  });

  test('between the news the roof sign shows the real weather, and nothing of a weather that is only guessed', () => {
    const director = new Director(tiers);
    const real = air.airOf({ ...REPORT, sky: 'snow', force: 3, tempC: -12 }, JULY);
    director.setAir(real);
    director.update(0.1);
    assert.equal(director.scene.weatherSign, '−12° СНЕГОПАД');
    assert.equal(director.scene.weatherSign, text.weatherLine(real));
    director.setAir(air.airOf(null, JULY));
    director.update(0.1);
    assert.equal(director.scene.weatherSign, null);
    assert.equal(new Director(tiers).scene.weatherSign, null, 'and nothing before the weather is known');
  });

  test('a thunderstorm: lightning now and then, each stroke heard a moment later all over the town; then quiet', () => {
    const director = new Director(tiers);
    director.setAir(skyOfTown('clear'));
    const run = (seconds: number) => {
      let strokes = 0;
      const heard = [];
      for (let i = 0; i < seconds * 10; i++) {
        director.update(0.1);
        if (director.storm.strike && director.storm.strike.age === 0) {
          strokes++;
          assert.ok(director.storm.strike.at > 0.1 && director.storm.strike.at < 0.9);
        }
        heard.push(...director.takeCues());
      }
      return { strokes, heard };
    };
    assert.deepEqual(run(30), { strokes: 0, heard: [] }, 'no storm, no lightning');

    director.setAir(skyOfTown('storm'));
    const storm = run(90);
    assert.ok(storm.strokes >= 5 && storm.strokes <= 19, `${storm.strokes} strokes in 90 seconds`);
    assert.ok(storm.heard.length >= storm.strokes - 1 && storm.heard.length <= storm.strokes);
    assert.deepEqual([...new Set(storm.heard.map(cue => `${cue.name}:${cue.x}`))], ['thunder:null']);

    director.setAir(skyOfTown('rain'));
    const afterwards = run(60);
    assert.equal(afterwards.strokes, 0);
    assert.ok(afterwards.heard.length <= 1, 'at most the thunder of the last stroke');
    assert.equal(director.storm.strike, null);
  });
});
