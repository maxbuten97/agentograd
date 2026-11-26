/**
 * The air of the town: what its sky does, what falls from it, what lies on the ground, which season
 * it is, where its sun stands and what its clock shows. Worked out from the weather report of the server
 * (server/weather.js), when there is one, and from the calendar. The weather is never set by hand:
 * the town has the weather of its city, or none to speak of. Pure: no drawing here.
 */

import { DAYLIGHT, WEATHER_FRESH_MS } from '../config.js';
import { lookup } from '../lookup.js';

/** @import { Weather } from '../../../types/facts.js' */

export const SKIES = ['clear', 'cloudy', 'overcast', 'fog', 'rain', 'snow', 'storm'];

/**
 * @typedef {object} Air
 * @property {'clear'|'cloudy'|'overcast'|'fog'|'rain'|'snow'|'storm'} sky
 * @property {number} force how hard it falls: 0 nothing, 1 light, 2 steady, 3 heavy
 * @property {'rain'|'snow'|null} fall what falls from the sky
 * @property {boolean} thunder
 * @property {number} cloud how much of the sky is covered, 0..1
 * @property {number} gloom how much of the daylight the sky takes away, 0..1
 * @property {number} wind -1..1: how hard the wind blows across the picture; positive is to the right
 * @property {boolean} snow snow lies on the ground and on the roofs
 * @property {'winter'|'spring'|'summer'|'autumn'} season
 * @property {number|null} tempC degrees outdoors, when the weather is known
 * @property {'report'|'calendar'} from where this air is known from: the weather report of the person's
 *           city; or nothing but the calendar — which is a guess, so that an air "from the calendar"
 *           turning into another, or the other way, is no change of weather
 */

/** @type {Array<Air['season']>} */
const SEASONS = ['winter', 'spring', 'summer', 'autumn'];

/**
 * @param {Date} date
 * @param {boolean} [south] in the southern hemisphere the seasons are the other way round
 * @returns {Air['season']} by the calendar: winter is December to February in the north
 */
export function seasonOf(date, south = false) {
  const quarter = Math.floor(((date.getMonth() + 1) % 12) / 3);
  return SEASONS[(quarter + (south ? 2 : 0)) % 4];
}

/** What falls from a sky. */
const FALL = lookup({ rain: 'rain', storm: 'rain', snow: 'snow' });
/** A wind of this speed and more blows as hard as the picture can show. */
const GALE_KMH = 45;

/**
 * How much of the daylight a sky takes away, 0..1.
 * @param {Air['sky']} sky
 * @param {number} force
 */
function gloomOf(sky, force) {
  switch (sky) {
    case 'cloudy': return 0.12;
    case 'overcast': return 0.4;
    case 'fog': return 0.45;
    case 'rain': return 0.4 + 0.1 * force;
    case 'snow': return 0.3 + 0.07 * force;
    case 'storm': return Math.min(0.9, 0.75 + 0.05 * force);
    default: return 0;
  }
}

/**
 * The parts of the air that follow from the sky alone.
 * @param {Air['sky']} sky
 * @param {number} force how hard the report says it falls
 * @param {number} cloud how much of the sky is covered, 0..1
 * @returns {Pick<Air, 'sky'|'force'|'fall'|'thunder'|'cloud'|'gloom'>}
 */
function under(sky, force, cloud) {
  const fall = FALL[sky] || null;
  // a sky nothing falls from has no force; one that rains or snows has at least a little
  const strength = fall ? Math.max(1, force) : 0;
  return { sky, force: strength, fall, thunder: sky === 'storm', cloud, gloom: gloomOf(sky, strength) };
}

/**
 * @param {Weather|null} weather the report of the server (`Weather` of server/forecast.js); null when it has none
 * @param {Date} date today, for the season
 * @returns {Air}
 */
export function airOf(weather, date) {
  const season = seasonOf(date, Boolean(weather && weather.south));
  // nothing is known: a fair day, and snow where the calendar says winter
  if (!weather) return { ...under('clear', 0, 0.25), wind: 0, snow: season === 'winter', season, tempC: null, from: 'calendar' };
  const falls = Boolean(FALL[weather.sky]);
  const cloud = Math.max(weather.cloud / 100, falls ? 0.7 : 0);
  // (seen from the south: a wind from the west blows to the right)
  const wind = Math.min(1, weather.windKmh / GALE_KMH) * -Math.sin((weather.windFrom * Math.PI) / 180);
  return { ...under(weather.sky, weather.force, cloud), wind, snow: weather.snowCm >= 1, season, tempC: weather.tempC, from: 'report' };
}

/**
 * A report says what the weather is only for a while after it was observed: one that a stopped
 * stream or a sleeping computer left behind is no weather.
 * @param {Weather|null|undefined} weather the latest report the page has
 * @param {number} now epoch milliseconds
 * @returns {Weather|null} the report while it is fresh, otherwise null
 */
export function freshReport(weather, now) {
  return weather && now - weather.at <= WEATHER_FRESH_MS ? weather : null;
}

const DAY_MIN = 1440;

/**
 * The minute of the day (with its fraction) on a clock that is `offsetMin` minutes ahead of UTC.
 * @param {number} offsetMin
 * @param {number} now epoch milliseconds
 */
const minuteAt = (offsetMin, now) => (((now / 60000 + offsetMin) % DAY_MIN) + DAY_MIN) % DAY_MIN;

/**
 * What the clock of the town shows: the day of the week and the time in the city its weather is
 * reported for, wherever the device that shows the town happens to be. Where the report does not
 * say how that city's clock stands (or there is no report), it is the clock of the device.
 * @param {Weather|null} weather the report of the server
 * @param {number} now epoch milliseconds
 * @param {Date} device the same moment as this device sees it
 * @returns {{weekday: number, hour: number, minute: number, ofCity: boolean}} `weekday` counts from
 *          Sunday, which is 0; `ofCity` says whose clock it is: the city's (true) or the device's.
 *          The name of the city may stand beside the first only.
 */
export function townClock(weather, now, device) {
  const offsetMin = weather ? weather.offsetMin : null;
  if (!Number.isFinite(offsetMin)) return { weekday: device.getDay(), hour: device.getHours(), minute: device.getMinutes(), ofCity: false };
  const minute = Math.floor(minuteAt(offsetMin, now));
  // (1970 began on a Thursday)
  const weekday = (((Math.floor((now / 60000 + offsetMin) / DAY_MIN) + 4) % 7) + 7) % 7;
  return { weekday, hour: Math.floor(minute / 60), minute: minute % 60, ofCity: true };
}

/**
 * The hour of the town's own day (see config.js DAYLIGHT) the sky is at. Where the sunrise and the
 * sunset of the place are known, the town's sun rises and sets with the real one: the real day and
 * the real night are stretched onto the town's. Otherwise the sky follows the clock of this device.
 * @param {Weather|null} weather the report of the server
 * @param {number} now epoch milliseconds
 * @param {number} clockHour the hour on this device's clock, 0..24
 * @returns {number} 0..24
 */
export function skyHour(weather, now, clockHour) {
  const sun = weather && weather.sun;
  if (!sun) return clockHour;
  const hour = minuteAt(sun.offsetMin, now) / 60;
  const { sunrise, sunset } = DAYLIGHT;
  const day = sun.set - sun.rise;
  if (hour >= sun.rise && hour < sun.set) return sunrise + ((hour - sun.rise) / day) * (sunset - sunrise);
  const intoNight = (hour - sun.set + 24) % 24;
  return (sunset + (intoNight / (24 - day)) * (24 - (sunset - sunrise))) % 24;
}
