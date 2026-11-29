/**
 * The weather service and the address service, played for tests: what they answer (the shape of
 * real answers, the numbers made up), and functions that stand in for them, so that no request
 * leaves this computer.
 *
 * (The kit is kept outside test/: the test runner takes every file of that folder for a test.)
 */

import { WeatherWatch } from '../server/weather.ts';
import type { Fetch, FetchAnswer, FetchOptions } from '../types/fetch.ts';
import type { Weather } from '../types/facts.ts';

/** What a played service does with a question: answers, answers later, or fails as `fetch` does when nobody can be reached. */
type Played = FetchAnswer | Promise<FetchAnswer> | Error;
type WatchOptions = ConstructorParameters<typeof WeatherWatch>[0];
type OnPlace = WeatherWatch['onPlace'];

const GEOCODING = {
  results: [
    { id: 2950159, name: 'Берлин', latitude: 52.52437, longitude: 13.41053, country_code: 'DE', country: 'Германия', admin1: 'Берлин', timezone: 'Europe/Berlin' },
    { id: 5083330, name: 'Берлин', latitude: 44.46867, longitude: -71.18508, country_code: 'US', country: 'США', admin1: 'Нью-Гэмпшир', admin2: 'Коос' },
  ],
  generationtime_ms: 0.2,
};
const BERLIN = { name: 'Берлин, Германия', latitude: 52.52, longitude: 13.41 };

const FORECAST = {
  latitude: 52.52,
  longitude: 13.42,
  utc_offset_seconds: 3600,
  timezone: 'Europe/Berlin',
  current: { time: 1795351500, interval: 900, temperature_2m: 4.9, weather_code: 61, cloud_cover: 97, wind_speed_10m: 11.4, wind_direction_10m: 305, snow_depth: 0 },
  daily: { time: [1795302000], sunrise: [1795329540], sunset: [1795359840] },
};
/** What the town is told of that answer. */
const REPORT: Weather = {
  sky: 'rain', force: 1, tempC: 5, windKmh: 11, windFrom: 305, cloud: 97, snowCm: 0, south: false,
  sun: { rise: 7.5, set: 16, offsetMin: 60 }, offsetMin: 60, at: 1795351500000,
};

/** @param changes what the service says otherwise of the weather now: of any kind, as a service may send anything */
const forecast = (changes: Record<string, unknown>) => ({ ...FORECAST, current: { ...FORECAST.current, ...changes } });

/** What the address service answers for a computer in Potsdam, which is in the time zone of Berlin (the shape of real answers). */
const ADDRESS = { success: true, country: 'Германия', country_code: 'DE', region: 'Бранденбург', city: 'Потсдам', latitude: 52.3988611, longitude: 13.0656605, timezone: { id: 'Europe/Berlin' } };
const POTSDAM = { name: 'Потсдам, Бранденбург, Германия', latitude: 52.4, longitude: 13.07 };
/** The same question asked through a VPN that comes out in Amsterdam: another country, whose clocks show the same time. */
const ADDRESS_ABROAD = { success: true, country: 'Нидерланды', country_code: 'NL', region: 'Северная Голландия', city: 'Амстердам', latitude: 52.3740, longitude: 4.8897, timezone: { id: 'Europe/Amsterdam' } };

const ok = (body: unknown): FetchAnswer => ({ ok: true, status: 200, json: async () => body });
const unreachable = () => Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });

/**
 * The services played by a function: `answers.place()` and `answers.weather()` say what the weather
 * service answers now, `answers.address()` what the address service does (it is silent when not given).
 */
function service(answers: {place: () => Played, weather: () => Played, address?: () => Played}) {
  const asked: Array<{url: string, options: FetchOptions|undefined}> = [];
  const fetch: Fetch = async (url, options) => {
    asked.push({ url: String(url), options });
    const to = new URL(String(url)).hostname;
    const answer = to === 'ipwho.is' ? (answers.address ? answers.address() : unreachable())
      : to === 'geocoding-api.open-meteo.com' ? answers.place() : answers.weather();
    if (answer instanceof Error) throw answer;
    return answer;
  };
  /** whom the questions went to since the last look: 'address', 'name' (the weather service asked for a place by name), 'weather' */
  const whom = () => asked.splice(0).map(({ url }) => ({ 'ipwho.is': 'address', 'geocoding-api.open-meteo.com': 'name', 'api.open-meteo.com': 'weather' } as Record<string, string|undefined>)[new URL(url).hostname]);
  return { fetch, asked, whom };
}

/**
 * A watch over Berlin with a clock of its own; `said` are the lines it logged, `found` the places it
 * reported (with how each was found in `foundBy`).
 */
function watchOver(net: {fetch: Fetch}, options: Partial<WatchOptions> = {}) {
  const said: string[] = [];
  const found: Array<Parameters<OnPlace>[0]> = [];
  const foundBy: Array<Parameters<OnPlace>[1]> = [];
  const time = { now: 1000 };
  const onPlace: OnPlace = (place, by) => {
    found.push(place);
    foundBy.push(by);
  };
  const watch = new WeatherWatch({ city: 'Берлин', fetch: net.fetch, log: line => said.push(line), onPlace, clock: () => time.now, ...options });
  return { watch, said, found, foundBy, time };
}

/** The same in a computer whose clock is in the time zone of Berlin and whose owner named no city. */
const watchByItself = (net: {fetch: Fetch}, options: Partial<WatchOptions> = {}) => watchOver(net, { city: 'Berlin', zone: 'Europe/Berlin', ...options });

export { GEOCODING, BERLIN, FORECAST, REPORT, forecast, ADDRESS, POTSDAM, ADDRESS_ABROAD, ok, unreachable, service, watchOver, watchByItself };
