'use strict';

/** Reading the command line of the programs a person starts by hand: the local server and the collector. */

/** A mistake in how a program was started: explained to the person, not a crash. */
class UsageError extends Error {}

/**
 * @param {string[]} argv the arguments as typed
 * @param {Record<string, 'value'|'switch'>} flags what the program accepts: `--name <value>` (or `--name=value`),
 *        or a bare `--name`
 * @param {Record<string, string>} [aliases] other spellings of the same flags: { '-h': '--help' }
 * @returns {Record<string, string|true>} by flag: its value, or true for a switch that was given
 */
function readFlags(argv, flags, aliases = {}) {
  const given = {};
  for (let i = 0; i < argv.length; i++) {
    const eq = argv[i].indexOf('=');
    const written = eq === -1 ? argv[i] : argv[i].slice(0, eq);
    const flag = Object.hasOwn(aliases, written) ? aliases[written] : written;
    if (!Object.hasOwn(flags, flag)) throw new UsageError(`Неизвестный параметр: ${argv[i]}`);
    if (flags[flag] === 'switch') {
      // a switch is on by being there: "--forget=false" does not say what it seems to
      if (eq !== -1) throw new UsageError(`Параметр ${written} пишется без значения.`);
      given[flag] = true;
      continue;
    }
    const value = eq === -1 ? argv[++i] : argv[i].slice(eq + 1);
    if (!value || !value.trim()) throw new UsageError(`У параметра ${written} нет значения.`);
    // "--city --no-city" is a parameter left without its value, not a city of that name
    if (value.trim().startsWith('-')) throw new UsageError(`У параметра ${written} нет значения: «${value}» — это другой параметр.`);
    given[flag] = value.trim();
  }
  return given;
}

/**
 * What `--city` and `--no-city` say together: both programs take them (see server/weather.js openWeather).
 * @type {Record<string, 'value'|'switch'>}
 */
const CITY_FLAGS = { '--city': 'value', '--no-city': 'switch' };

/** `--city auto`: no city of one's own: the program finds the place out by itself, anew. */
const AUTOMATIC = /^(auto|авто)$/i;

/**
 * @returns {{city: string|null, auto: boolean, forget: boolean}} a city named in this run; or `auto`: the
 *          place is found out by the program, anew; or `forget`: no weather at all. All false: as in the last run.
 */
function cityAsked(given) {
  if (given['--city'] && given['--no-city']) throw new UsageError('Параметры --city и --no-city вместе не имеют смысла: укажите один.');
  const named = given['--city'] || null;
  const auto = named !== null && AUTOMATIC.test(named);
  return { city: auto ? null : named, auto, forget: Boolean(given['--no-city']) };
}

const CITY_HELP = `  --city <город>     погода в городке — этого города. Без параметра город определяется сам:
                     по интернет-адресу компьютера (его называет ipwho.is), а если адрес ведёт
                     не туда (VPN) или служба молчит — по часовому поясу. Погоду сообщает
                     open-meteo.com: туда уходят название города и его координаты, больше ничего.
                     Город запоминается.
                     Если городов с таким названием несколько: --city "Берлин, США"
                     --city auto — определить город заново
  --no-city          без погоды: ничего и ни у кого не запрашивается`;

module.exports = { UsageError, readFlags, CITY_FLAGS, cityAsked, CITY_HELP };
