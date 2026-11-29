// What the services say, read (server/forecast.ts, server/zone.ts, server/whereabouts.ts): the place
// out of an answer of the weather service's geocoder, the weather out of an answer of its forecast,
// the time zones of a computer and of a country, and whether an internet address can be believed.
//
// No request leaves this computer here: the weather service and the address service are played by
// functions (testkit/weather.ts).

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { readWeather, placeIn, skyOf, cityOf, forecastUrl, geocodingUrl } from '../server/forecast.ts';
import { cityOfZone, sameZone, zoneName, zonesOf, offsetOf, sameClock } from '../server/zone.ts';
import { whereabouts, ADDRESS_URL } from '../server/whereabouts.ts';
import { GEOCODING, BERLIN, FORECAST, REPORT, forecast, ADDRESS, POTSDAM, ADDRESS_ABROAD } from '../testkit/weather.ts';
import type { Place } from '../server/forecast.ts';

// ---------------------------------------------------------------------------------------------
// The answers of the service
// ---------------------------------------------------------------------------------------------

describe('reading the weather service', () => {
  test('a forecast is reduced to what the town shows', () => {
    assert.deepEqual(readWeather(FORECAST, BERLIN), REPORT);
  });

  test('the code of the weather says what the sky does and how hard', () => {
    const cases = [
      [0, 'clear', 0], [1, 'clear', 0], [2, 'cloudy', 0], [3, 'overcast', 0], [45, 'fog', 0], [48, 'fog', 0],
      [51, 'rain', 1], [55, 'rain', 2], [61, 'rain', 1], [63, 'rain', 2], [65, 'rain', 3], [67, 'rain', 3], [82, 'rain', 3],
      [71, 'snow', 1], [73, 'snow', 2], [75, 'snow', 3], [77, 'snow', 1], [86, 'snow', 3],
      [95, 'storm', 2], [96, 'storm', 3], [99, 'storm', 3],
    ];
    for (const [code, sky, force] of cases) assert.deepEqual(skyOf(code, 50), [sky, force], `code ${code}`);
    // what falls has a force, what does not fall has none
    for (const [code] of cases) {
      const [sky, force] = skyOf(code, null);
      assert.equal(force > 0, ['rain', 'snow', 'storm'].includes(sky), `code ${code}`);
    }
  });

  test('a code the table does not know is read by the clouds alone', () => {
    for (const code of [4, 42, 100, -1, '61', null, undefined, 'constructor']) {
      assert.deepEqual(skyOf(code, 10), ['clear', 0], String(code));
      assert.deepEqual(skyOf(code, 50), ['cloudy', 0], String(code));
      assert.deepEqual(skyOf(code, 90), ['overcast', 0], String(code));
      assert.deepEqual(skyOf(code, null), ['clear', 0], String(code));
    }
    assert.equal(readWeather(forecast({ weather_code: 42, cloud_cover: 90 }), BERLIN)!.sky, 'overcast');
  });

  test('snow depth comes in metres, the wind is put on 0..359, numbers out of all reason are held back', () => {
    assert.equal(readWeather(forecast({ snow_depth: 0.17 }), BERLIN)!.snowCm, 17);
    assert.equal(readWeather(forecast({ snow_depth: null }), BERLIN)!.snowCm, 0);
    assert.equal(readWeather(forecast({ snow_depth: undefined }), BERLIN)!.snowCm, 0);
    assert.equal(readWeather(forecast({ wind_direction_10m: 360 }), BERLIN)!.windFrom, 0);
    assert.equal(readWeather(forecast({ wind_direction_10m: undefined, wind_speed_10m: undefined }), BERLIN)!.windKmh, 0);
    assert.equal(readWeather(forecast({ temperature_2m: 99 }), BERLIN)!.tempC, 60);
    assert.equal(readWeather(forecast({ temperature_2m: -120 }), BERLIN)!.tempC, -90);
    assert.equal(readWeather(forecast({ temperature_2m: -0.4 }), BERLIN)!.tempC, 0, 'no minus zero');
    assert.ok(Object.is(readWeather(forecast({ temperature_2m: -0.4 }), BERLIN)!.tempC, 0), 'no minus zero');
    // without the cloud cover, the usual one of that sky
    assert.equal(readWeather(forecast({ cloud_cover: undefined }), BERLIN)!.cloud, 100);
    assert.equal(readWeather(forecast({ cloud_cover: undefined, weather_code: 0 }), BERLIN)!.cloud, 10);
  });

  test('sunrise and sunset are given to the half hour: they say where the city is no better than the time zone does', () => {
    // every moment of a day, to the minute: the hour said is a whole half hour, and at most a quarter of an hour off
    const midnight = 1795302000; // the place's midnight: 23:00 UTC, its clock being an hour ahead
    for (let minute = 0; minute < 24 * 60; minute += 1) {
      const rise = midnight + minute * 60;
      const set = midnight + 23 * 3600 + 59 * 60;
      const sun = readWeather({ ...FORECAST, daily: { sunrise: [rise], sunset: [set] } }, BERLIN)!.sun;
      if (!sun) continue; // a sunrise rounded up to the sunset: no day
      assert.ok(Number.isInteger(sun.rise * 2) && Number.isInteger(sun.set * 2), JSON.stringify(sun));
      assert.ok(Math.abs(sun.rise - minute / 60) <= 0.25, `${minute} min: ${sun.rise}`);
    }
  });

  test('south of the equator the report says so', () => {
    assert.equal(readWeather(FORECAST, { ...BERLIN, latitude: -33.87 })!.south, true);
    assert.equal(readWeather(FORECAST, { ...BERLIN, latitude: 0 })!.south, false);
  });

  test('sunrise and sunset are hours of the place\'s own day; where there is no such day, there are none', () => {
    const sunOf = (daily: unknown, offset = 3600) => readWeather({ ...FORECAST, utc_offset_seconds: offset, daily }, BERLIN)!.sun;
    // the same moments on a clock five hours behind UTC are other hours
    assert.deepEqual(sunOf(FORECAST.daily, -5 * 3600), { rise: 1.5, set: 10, offsetMin: -300 });
    for (const daily of [undefined, null, {}, { sunrise: [], sunset: [] }, { sunrise: ['07:39'], sunset: ['16:04'] }, { sunrise: 1795329540, sunset: 1795359840 }]) {
      assert.equal(sunOf(daily), null, JSON.stringify(daily));
    }
    // a polar night: the sun "rises" and "sets" at the same moment
    assert.equal(sunOf({ sunrise: [1795329540], sunset: [1795329540] }), null);
    // a sunset after the place's midnight
    assert.equal(sunOf({ sunrise: [1795329540], sunset: [1795329540 + 20 * 3600] }), null);
    assert.equal(readWeather({ ...FORECAST, utc_offset_seconds: undefined }, BERLIN)!.sun, null);
  });

  test('an answer without the weather of now is no weather', () => {
    const answers = [undefined, null, 5, 'rain', [], {}, { current: null }, { current: [] }, { current: { time: 1795351500 } }, { current: { temperature_2m: 3 } },
      forecast({ time: 0 }), forecast({ time: '2026-11-22T13:45' }), forecast({ temperature_2m: '4.9' }), { error: true, reason: 'Latitude must be in range of -90 to 90°.' }];
    for (const body of answers) assert.equal(readWeather(body, BERLIN), null, JSON.stringify(body));
  });

  test('the place is the first one found, or the first one in the country or region that was named', () => {
    assert.deepEqual(placeIn(GEOCODING, ''), BERLIN);
    const american = { name: 'Берлин, Нью-Гэмпшир, США', latitude: 44.47, longitude: -71.19 };
    for (const within of ['США', 'сша', ' us ', 'Нью-Гэмпшир', 'нью', 'Коос']) assert.deepEqual(placeIn(GEOCODING, within), american, within);
    assert.deepEqual(placeIn(GEOCODING, 'германия'), BERLIN);
    assert.equal(placeIn(GEOCODING, 'Франция'), null);
  });

  test('the city of a time zone: by its name, by the name it has now when the zone still has the old one', () => {
    const cases = [
      ['Asia/Tomsk', 'Tomsk'], ['Europe/Moscow', 'Moscow'], ['America/Argentina/Buenos_Aires', 'Buenos Aires'], ['America/Port-au-Prince', 'Port-au-Prince'],
      ['Asia/Calcutta', 'Kolkata'], ['Asia/Saigon', 'Ho Chi Minh City'], ['Europe/Kiev', 'Kyiv'], ['Asia/Katmandu', 'Kathmandu'], ['Asia/Rangoon', 'Yangon'],
      ['UTC', null], ['Etc/GMT+3', null], ['Etc/UTC', null], [undefined, null], ['', null], ['Asia/Кемерово', null],
    ];
    for (const [zone, city] of cases) assert.equal(cityOfZone(zone), city, String(zone));
  });

  test('two names of one time zone are one zone; what is no zone is equal only to itself', () => {
    assert.equal(zoneName('Asia/Calcutta'), zoneName('Asia/Kolkata'));
    assert.equal(zoneName('No/Such_Zone'), null);
    for (const [one, other, same] of [
      ['Asia/Tomsk', 'Asia/Tomsk', true], ['Asia/Calcutta', 'Asia/Kolkata', true], ['Europe/Kiev', 'Europe/Kyiv', true],
      ['Asia/Tomsk', 'Asia/Novosibirsk', false], ['Europe/Berlin', 'Europe/Amsterdam', false], ['No/Such_Zone', 'No/Such_Zone', true],
      ['No/Such_Zone', 'Asia/Tomsk', false], [undefined, 'Asia/Tomsk', false], ['Asia/Tomsk', null, false], [undefined, undefined, false],
    ]) assert.equal(sameZone(one, other), same, `${one} and ${other}`);
  });

  test('a country has its time zones, a zone has its clock, and two zones can share one', () => {
    const russia = zonesOf('RU');
    for (const zone of ['Europe/Moscow', 'Europe/Kirov', 'Asia/Tomsk', 'Asia/Krasnoyarsk', 'Asia/Novokuznetsk']) assert.ok(russia.includes(zone), zone);
    assert.ok(!russia.includes('Europe/Berlin'));
    assert.deepEqual(zonesOf('ru'), russia, 'the code in either case');
    assert.deepEqual(zonesOf('NL'), ['Europe/Amsterdam']);
    for (const none of ['', 'R', 'RUS', 'Россия', 'Germany', '12', 'R1', undefined, null, 5, {}, ['RU']]) assert.deepEqual(zonesOf(none), [], JSON.stringify(none));
    assert.deepEqual(zonesOf('XX'), [], 'a code of two letters that is no country');

    const winter = Date.UTC(2026, 0, 15, 12);
    const summer = Date.UTC(2026, 6, 15, 12);
    assert.deepEqual([offsetOf('Asia/Tomsk', winter), offsetOf('Asia/Tomsk', summer)], [420, 420]);
    assert.deepEqual([offsetOf('Europe/Berlin', winter), offsetOf('Europe/Berlin', summer)], [60, 120]);
    assert.deepEqual([offsetOf('America/New_York', winter), offsetOf('America/New_York', summer)], [-300, -240]);
    assert.deepEqual([offsetOf('Asia/Kolkata', winter), offsetOf('Asia/Kathmandu', winter), offsetOf('America/St_Johns', winter)], [330, 345, -210], 'clocks on the half and the quarter hour');
    assert.equal(offsetOf('UTC', winter), 0);
    // a moment that is not on a whole minute, and one a second before midnight there
    assert.equal(offsetOf('Asia/Tomsk', winter + 59_999), 420);
    assert.equal(offsetOf('Asia/Tomsk', Date.UTC(2026, 0, 15, 16, 59, 59)), 420);
    for (const none of ['No/Such_Zone', '', undefined, null, 5]) assert.equal(offsetOf(none, winter), null, JSON.stringify(none));
    assert.equal(offsetOf('Asia/Tomsk', NaN), null);

    const now = Date.UTC(2026, 10, 23, 15);
    for (const [one, other, same] of [
      ['Europe/Kirov', 'Europe/Moscow', true], ['Asia/Novokuznetsk', 'Asia/Krasnoyarsk', true], ['America/Detroit', 'America/New_York', true],
      ['Europe/Amsterdam', 'Europe/Berlin', true], ['Europe/Istanbul', 'Europe/Moscow', true], ['Asia/Tomsk', 'Asia/Tomsk', true],
      // the same time in the winter, another in the summer; and the other way round
      ['Europe/Helsinki', 'Europe/Moscow', false], ['America/Phoenix', 'America/Denver', false],
      ['Asia/Novosibirsk', 'Europe/Moscow', false], ['No/Such_Zone', 'No/Such_Zone', false], [undefined, 'Europe/Moscow', false], ['Europe/Moscow', null, false],
    ]) assert.equal(sameClock(one, other, now), same, `${one} and ${other}`);
    // (asked in the summer, the answer is the same: the clocks are compared through the year)
    assert.equal(sameClock('Europe/Helsinki', 'Europe/Moscow', summer), false);
    assert.equal(sameClock('America/Phoenix', 'America/Los_Angeles', summer), false);
  });

  test('the address service names the place when the computer can be standing there by its clock', () => {
    assert.deepEqual(whereabouts(ADDRESS, 'Europe/Berlin'), { place: POTSDAM });
    // a hundredth of a degree: about a kilometre, and all that is kept
    assert.deepEqual(whereabouts({ ...ADDRESS, latitude: -33.86882, longitude: 151.20929 }, 'Europe/Berlin')!.place, { ...POTSDAM, latitude: -33.87, longitude: 151.21 });
    // the zone under either of its names
    const kolkata = { ...ADDRESS, city: 'Калькутта', region: 'Западная Бенгалия', country: 'Индия', country_code: 'IN', timezone: { id: 'Asia/Kolkata' } };
    for (const zone of ['Asia/Calcutta', 'Asia/Kolkata']) assert.equal(whereabouts(kolkata, zone)!.place!.name, 'Калькутта, Западная Бенгалия, Индия', zone);
    // a city that is its own region is named once; parts that are missing are left out
    assert.equal(whereabouts({ ...ADDRESS, city: 'Берлин', region: 'Берлин' }, 'Europe/Berlin')!.place!.name, 'Берлин, Германия');
    assert.equal(whereabouts({ ...ADDRESS, region: '', country: undefined }, 'Europe/Berlin')!.place!.name, 'Потсдам');
    assert.equal(whereabouts({ ...ADDRESS, city: '  Потсдам  ', region: 'x'.repeat(500) }, 'Europe/Berlin')!.place!.name.length, 'Потсдам, , Германия'.length + 60);
  });

  test('a city with a time zone of its own is believed on the clock of the big zone beside it: the clocks agree, the country is the same', () => {
    // (Windows calls a whole region of its list by one name: Kirov's clock is "Europe/Moscow" there)
    const answer = (city: string, code: string, zone: string) => ({ ...ADDRESS, city, region: undefined, country: undefined, country_code: code, timezone: { id: zone } });
    const now = Date.UTC(2026, 10, 23, 15);
    for (const [city, code, there, clock] of [
      ['Киров', 'RU', 'Europe/Kirov', 'Europe/Moscow'], ['Кемерово', 'RU', 'Asia/Novokuznetsk', 'Asia/Krasnoyarsk'],
      ['Детройт', 'US', 'America/Detroit', 'America/New_York'], ['Луисвилл', 'US', 'America/Kentucky/Louisville', 'America/New_York'],
      ['Томск', 'RU', 'Asia/Tomsk', 'Asia/Tomsk'],
    ]) assert.equal(whereabouts(answer(city, code, there), clock, now)!.place!.name, city, `${city} on the clock of ${clock}`);
  });

  test('where the computer cannot be by its clock is where the connection comes out, not where it stands', () => {
    assert.deepEqual(whereabouts(ADDRESS_ABROAD, 'Europe/Berlin'), { elsewhere: 'Амстердам, Северная Голландия, Нидерланды' });
    assert.deepEqual(whereabouts(ADDRESS, 'Asia/Tomsk'), { elsewhere: POTSDAM.name });
    const answer = (city: string, code: string, zone: string) => ({ ...ADDRESS, city, region: undefined, country: undefined, country_code: code, timezone: { id: zone } });
    const now = Date.UTC(2026, 10, 23, 15);
    for (const [city, code, there, clock, why] of [
      ['Амстердам', 'NL', 'Europe/Amsterdam', 'Europe/Berlin', 'the same time, another country: a VPN of the neighbours'],
      ['Стамбул', 'TR', 'Europe/Istanbul', 'Europe/Moscow', 'the same time all the year, another country'],
      ['Франкфурт', 'DE', 'Europe/Berlin', 'Asia/Tomsk', 'another country, another time'],
      ['Новосибирск', 'RU', 'Asia/Novosibirsk', 'Europe/Moscow', 'the same country, another time'],
      ['Финикс', 'US', 'America/Phoenix', 'America/Denver', 'the same country and the same time in the winter only'],
      ['Вена', 'DE', 'Europe/Vienna', 'Europe/Vienna', 'a country that does not keep the zone of the clock'],
      ['Киров', 'XX', 'Europe/Kirov', 'Europe/Moscow', 'a country nobody knows'],
      ['Киров', 'RU', 'No/Such_Zone', 'Europe/Moscow', 'a zone nobody knows'],
    ]) assert.deepEqual(whereabouts(answer(city, code, there), clock, now), { elsewhere: city }, why);
    // a clock that is in no place can confirm no address
    for (const zone of ['UTC', 'Etc/GMT+3', '', undefined, null]) assert.deepEqual(whereabouts(ADDRESS, zone!), { elsewhere: POTSDAM.name }, String(zone));
  });

  test('an answer that names no city, or does not say what to check it by, is no answer', () => {
    const odd = [undefined, null, 5, 'Потсдам', [], {}, { success: false, message: 'You have exceeded your monthly limit' }, { ...ADDRESS, success: false },
      { ...ADDRESS, city: '' }, { ...ADDRESS, city: '   ' }, { ...ADDRESS, city: 5 }, { ...ADDRESS, city: undefined }, { ...ADDRESS, timezone: undefined },
      { ...ADDRESS, timezone: 'Europe/Berlin' }, { ...ADDRESS, timezone: { id: 5 } }, { ...ADDRESS, latitude: '52.4' }, { ...ADDRESS, longitude: null },
      { ...ADDRESS, latitude: 95 }, { ...ADDRESS, longitude: -190 }, { ...ADDRESS, latitude: NaN },
      { ...ADDRESS, country_code: undefined }, { ...ADDRESS, country_code: 49 }, { ...ADDRESS, country_code: null }];
    for (const body of odd) assert.equal(whereabouts(body, 'Europe/Berlin'), null, JSON.stringify(body));
  });

  test('the address service is asked one question, with nothing in it about who asks', () => {
    const url = new URL(ADDRESS_URL);
    assert.equal(url.origin, 'https://ipwho.is');
    assert.equal(url.pathname, '/', 'no address is named: the service sees the one the question comes from');
    assert.deepEqual([...url.searchParams.keys()].sort(), ['fields', 'lang']);
    const fields = url.searchParams.get('fields')!.split(',');
    assert.ok(!fields.includes('ip'), 'the answer is not asked to repeat the address');
    for (const needed of ['city', 'country_code', 'latitude', 'longitude', 'timezone.id']) assert.ok(fields.includes(needed), needed);
  });

  test('the city of a place is its name alone', () => {
    assert.equal(cityOf(BERLIN), 'Берлин');
    assert.equal(cityOf(POTSDAM), 'Потсдам');
    assert.equal(cityOf({ name: 'Нью-Йорк , Нью-Йорк, США' } as Place), 'Нью-Йорк');
    assert.equal(cityOf({ name: 'Потсдам' } as Place), 'Потсдам');
  });

  test('a place found for a time zone must be in it, whichever of its names either side uses', () => {
    const kolkata = { results: [{ name: 'Kolkata', latitude: 22.56, longitude: 88.36, country: 'Индия', timezone: 'Asia/Kolkata' }] };
    const found = { name: 'Kolkata, Индия', latitude: 22.56, longitude: 88.36 };
    for (const zone of ['Asia/Calcutta', 'Asia/Kolkata']) assert.deepEqual(placeIn(kolkata, '', zone), found, zone);
    assert.equal(placeIn(kolkata, '', 'Asia/Dhaka'), null);
    assert.equal(placeIn(kolkata, '', 'No/Such_Zone'), null);
    assert.equal(placeIn({ results: [{ ...kolkata.results[0], timezone: 'Nowhere/At_All' }] }, '', 'Asia/Kolkata'), null);
    assert.equal(placeIn({ results: [{ ...kolkata.results[0], timezone: undefined }] }, '', 'Asia/Kolkata'), null);
    assert.deepEqual(placeIn(GEOCODING, '', 'Europe/Berlin'), BERLIN);
    assert.equal(placeIn(GEOCODING, '', 'America/New_York'), null, 'the Berlin of New Hampshire names no zone');
  });

  test('an answer without a usable place is no place', () => {
    const odd = [undefined, null, 5, [], {}, { generationtime_ms: 0.05 }, { results: 'Берлин' }, { results: [] }, { results: [null, 'Берлин', 5] },
      { results: [{ name: 'Берлин' }] }, { results: [{ name: '', latitude: 1, longitude: 1 }] }, { results: [{ name: 'Нигде', latitude: 95, longitude: 10 }] },
      { results: [{ name: 'Нигде', latitude: 10, longitude: 190 }] }, { results: [{ name: 5, latitude: 10, longitude: 10 }] }];
    for (const body of odd) assert.equal(placeIn(body, ''), null, JSON.stringify(body));
  });

  test('the service is asked for a name, then for coordinates, and for nothing else', () => {
    const geocoding = new URL(geocodingUrl('Берлин, США'));
    assert.equal(geocoding.origin, 'https://geocoding-api.open-meteo.com');
    assert.equal(geocoding.searchParams.get('name'), 'Берлин', 'the country only picks among the answers: it is not sent');
    assert.deepEqual([...geocoding.searchParams.keys()].sort(), ['count', 'format', 'language', 'name']);

    const weather = new URL(forecastUrl(BERLIN));
    assert.equal(weather.origin, 'https://api.open-meteo.com');
    assert.deepEqual([...weather.searchParams.keys()].sort(), ['current', 'daily', 'forecast_days', 'latitude', 'longitude', 'timeformat', 'timezone', 'wind_speed_unit']);
    assert.equal(weather.searchParams.get('latitude'), '52.52');
    assert.equal(weather.searchParams.get('longitude'), '13.41');
    assert.ok(!decodeURIComponent(weather.href).includes('Берлин'), 'the name of the city is not sent with the coordinates');
  });
});
