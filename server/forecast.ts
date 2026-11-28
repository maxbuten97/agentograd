/**
 * What the weather service says, read: the place out of an answer of its geocoder, the weather out
 * of an answer of its forecast, and the addresses both are asked at. Open-Meteo (open-meteo.com:
 * free, no key, no account). Pure: nothing is asked from here; server/weather.ts does the asking.
 */

import { sameZone } from './zone.ts';
import type { Weather, Sun } from '../types/facts.ts';

const SOURCE = 'open-meteo.com';
const GEOCODING_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';

/** Places of one name this near each other (in degrees) are one place: the service has merely measured it again. */
const SAME_PLACE_DEG = 0.05;

export interface Place {
  /** as the service calls it, with its region and country: "Берлин, Германия" */
  name: string;
  latitude: number;
  longitude: number;
}

/**
 * What the town shows of the weather: `Weather` of types/facts.d.ts, the shape that travels to the
 * relay and to the page. What it says, as it is made here (`readWeather`):
 *   sky        what the sky does: clear, cloudy, overcast, fog, rain, snow, storm
 *   force      how hard it rains or snows: 0 nothing falls, 1 light, 2 steady, 3 heavy
 *   tempC      whole degrees Celsius
 *   windKmh    how fast the wind blows
 *   windFrom   where the wind blows from, in degrees (0 north, 90 east)
 *   cloud      how much of the sky is covered, 0..100
 *   snowCm     snow lying on the ground
 *   south      the place is in the southern hemisphere: its seasons are the other way round
 *   sun        today's sunrise and sunset as hours of the place's own day, to the half hour (see
 *              SUN_STEP_H), and how many minutes its clock is ahead of UTC; null where the sun does
 *              not both rise and set within the day
 *   offsetMin  how many minutes the clock of the place is ahead of UTC: what the town's own clock is
 *              set by. Said apart from the sun, because it is known also where there is no sunrise
 *              to speak of (a polar night); null only when the service does not tell it
 *   at         when it was observed, epoch milliseconds
 */

/** The sky and the force of what falls from it, as the table below has them. */
type SkyAndForce = [Weather['sky'], 0|1|2|3];

/**
 * WMO weather code -> the sky and the force of what falls from it. (Asked with whatever the service
 * sent for a code: what is no code of the table is not in it.)
 */
const BY_CODE: Map<unknown, SkyAndForce> = new Map([
  [0, ['clear', 0]], [1, ['clear', 0]], [2, ['cloudy', 0]], [3, ['overcast', 0]],
  [45, ['fog', 0]], [48, ['fog', 0]],
  // drizzle, freezing drizzle
  [51, ['rain', 1]], [53, ['rain', 1]], [55, ['rain', 2]], [56, ['rain', 1]], [57, ['rain', 2]],
  // rain, freezing rain, showers
  [61, ['rain', 1]], [63, ['rain', 2]], [65, ['rain', 3]], [66, ['rain', 1]], [67, ['rain', 3]],
  [80, ['rain', 1]], [81, ['rain', 2]], [82, ['rain', 3]],
  // snow, snow grains, snow showers
  [71, ['snow', 1]], [73, ['snow', 2]], [75, ['snow', 3]], [77, ['snow', 1]], [85, ['snow', 1]], [86, ['snow', 3]],
  // thunderstorm, with hail
  [95, ['storm', 2]], [96, ['storm', 3]], [99, ['storm', 3]],
]);

/** How much of the sky a kind of sky covers, when the service does not say. */
const USUAL_COVER = { clear: 10, cloudy: 50, overcast: 100, fog: 100, rain: 100, snow: 100, storm: 100 };

/**
 * @param code WMO weather code
 * @param cloud share of the sky covered, when known
 * @returns a code the table does not know is read by the clouds alone
 */
function skyOf(code: unknown, cloud: number|null): SkyAndForce {
  if (BY_CODE.has(code)) return BY_CODE.get(code)!;
  if (cloud === null || cloud < 35) return ['clear', 0];
  return [cloud < 80 ? 'cloudy' : 'overcast', 0];
}

/**
 * Whether something is a record of JSON (and no list of it). What is in one is whatever a service
 * sent, or a file kept: every field is looked at where it is read — by checks the compiler does not
 * follow (`Number.isFinite`), so to the compiler a field is of any type.
 */
const isRecord = (value: unknown): value is Record<string, any> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * Whether something is a place the weather can be asked about: it has a name, and lies on the globe.
 * (Whatever else it says is left as it is: a place that was saved says also what it was found for, and how.)
 */
const usablePlace = (place: unknown): place is Place & Record<string, unknown> => isRecord(place) && typeof place.name === 'string' && place.name !== ''
  && Number.isFinite(place.latitude) && Math.abs(place.latitude) <= 90
  && Number.isFinite(place.longitude) && Math.abs(place.longitude) <= 180;

/**
 * Picks the place out of an answer of the geocoding service.
 * @param body the answer
 * @param within '' or what the place must lie in: a country, its two-letter code, or a region
 * @param zone the time zone the place must be in (a city found by the name of a zone:
 *        "Moscow" of Europe/Moscow, not the one in Idaho)
 */
function placeIn(body: unknown, within: string, zone: string|null = null): Place|null {
  const found = isRecord(body) && Array.isArray(body.results)
    ? body.results.filter(item => isRecord(item) && typeof item.name === 'string' && item.name && Number.isFinite(item.latitude) && Number.isFinite(item.longitude))
    : [];
  const wanted = within.trim().toLowerCase();
  const liesIn = (item: Record<string, unknown>) => [item.country, item.country_code, item.admin1, item.admin2].some(part => typeof part === 'string' && part.toLowerCase().includes(wanted));
  const inZone = (item: Record<string, unknown>) => zone === null || sameZone(item.timezone, zone);
  const match = found.find(item => inZone(item) && (!wanted || liesIn(item)));
  if (!match) return null;
  const parts = [match.name, match.admin1, match.country].filter(part => typeof part === 'string' && part);
  // a hundredth of a degree is about a kilometre: all a forecast needs, and all that is sent
  const place = { name: [...new Set(parts)].join(', '), latitude: Math.round(match.latitude * 100) / 100, longitude: Math.round(match.longitude * 100) / 100 };
  return usablePlace(place) ? place : null;
}

/** The name of the city alone, as the town shows it: "Томск" of "Томск, Томская Область, Россия". */
const cityOf = (place: Place) => place.name.split(',')[0].trim();

/** Whether a place just found is the one already known, found once more. */
const samePlace = (one: Place, other: Place) => one.name === other.name
  && Math.abs(one.latitude - other.latitude) <= SAME_PLACE_DEG && Math.abs(one.longitude - other.longitude) <= SAME_PLACE_DEG;

/** @param city "Берлин", or "Берлин, США" to say which one */
function geocodingUrl(city: string) {
  const [name] = city.split(',');
  return `${GEOCODING_URL}?${new URLSearchParams({ name: name.trim(), count: '10', language: 'ru', format: 'json' })}`;
}

function forecastUrl(place: Place) {
  return `${FORECAST_URL}?${new URLSearchParams({
    latitude: String(place.latitude),
    longitude: String(place.longitude),
    current: 'temperature_2m,weather_code,cloud_cover,wind_speed_10m,wind_direction_10m,snow_depth',
    daily: 'sunrise,sunset',
    forecast_days: '1',
    timezone: 'auto',
    timeformat: 'unixtime',
    wind_speed_unit: 'kmh',
  })}`;
}

const DAY_S = 86400;

/**
 * Sunrise and sunset are given to the half hour. That is all the town needs, and the exact times
 * would say where the city is: the middle of the day gives the longitude, its length the latitude.
 * To the half hour they say no more than the time zone does.
 */
const SUN_STEP_H = 0.5;
const toSunStep = (hour: number) => Math.round(hour / SUN_STEP_H) * SUN_STEP_H;

/** Today's sunrise and sunset out of an answer of the forecast service; see Weather.sun. */
function sunOf(body: Record<string, any>): Sun|null {
  const daily = isRecord(body.daily) ? body.daily : {};
  const rise = Array.isArray(daily.sunrise) ? daily.sunrise[0] : null;
  const set = Array.isArray(daily.sunset) ? daily.sunset[0] : null;
  const offset = body.utc_offset_seconds;
  if (![rise, set, offset].every(Number.isFinite)) return null;
  const hourOf = (seconds: number) => toSunStep(((((seconds + offset) % DAY_S) + DAY_S) % DAY_S) / 3600);
  const sun = { rise: hourOf(rise), set: hourOf(set), offsetMin: Math.round(offset / 60) };
  // a polar day or night, or a sunset after the place's midnight: no day that begins and ends within the day
  return sun.set - sun.rise >= 0.5 ? sun : null;
}

/**
 * Reduces an answer of the forecast service to what the town shows.
 * @param body the answer, as it was parsed: whatever the service sent (it is looked at before
 *        anything of it is used, and so is each thing in it)
 * @param place the place that was asked about
 * @returns null when the answer holds no current weather
 */
function readWeather(body: any, place: Place): Weather|null {
  const current = isRecord(body) && isRecord(body.current) ? body.current : null;
  if (!current || !Number.isFinite(current.temperature_2m) || !Number.isFinite(current.time) || current.time <= 0) return null;
  // (rounding -0.4 gives a zero with a minus: "|| 0" takes the minus off)
  const whole = <Otherwise extends number|null>(value: unknown, min: number, max: number, otherwise: Otherwise) => (Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value as number))) || 0 : otherwise);
  const cloud = whole(current.cloud_cover, 0, 100, null);
  const [sky, force] = skyOf(current.weather_code, cloud);
  return {
    sky,
    force,
    tempC: whole(current.temperature_2m, -90, 60, 0),
    windKmh: whole(current.wind_speed_10m, 0, 300, 0),
    windFrom: whole(current.wind_direction_10m, 0, 360, 0) % 360,
    cloud: cloud === null ? USUAL_COVER[sky] : cloud,
    // the service gives the depth in metres
    snowCm: Number.isFinite(current.snow_depth) ? whole(current.snow_depth * 100, 0, 1000, 0) : 0,
    south: place.latitude < 0,
    sun: sunOf(body),
    offsetMin: Number.isFinite(body.utc_offset_seconds) ? whole(body.utc_offset_seconds / 60, -14 * 60, 14 * 60, null) : null,
    at: current.time * 1000,
  };
}

export { SOURCE, readWeather, placeIn, skyOf, cityOf, samePlace, usablePlace, forecastUrl, geocodingUrl };
