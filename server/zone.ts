/**
 * Time zones as a hint of where a computer is: every computer has one, and it says no more than
 * its clock already does. "Asia/Tomsk" names a city, and bounds the part of the world the computer
 * can be in: a country that keeps this zone, and the places of it whose clocks show the same time.
 *
 * (The name of a zone alone bounds too little and too much. Windows gives one name to a whole
 * region of its list: Kirov and Moscow are both "Europe/Moscow" there, though Kirov has a zone of
 * its own. And one clock is shared by many countries: Berlin's by Amsterdam and Paris.)
 */

/** The time zone this computer's clock is set to: "Asia/Tomsk". */
const systemZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * One name for a time zone, whichever of its names is given: zones are renamed with their cities
 * (Asia/Calcutta is Asia/Kolkata now), and a computer may know either. null for what is no zone.
 */
function zoneName(zone: string): string|null {
  try {
    return new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone;
  } catch (err) {
    if (err instanceof RangeError) return null; // a name Intl does not know is no time zone
    throw err;
  }
}

/**
 * Whether two names are names of one time zone: a service may say Asia/Kolkata where a computer
 * says Asia/Calcutta. A name Intl does not know is compared as it is written.
 */
function sameZone(one: unknown, other: unknown): boolean {
  if (typeof one !== 'string' || typeof other !== 'string') return false;
  return (zoneName(one) || one) === (zoneName(other) || other);
}

/**
 * The time zones of a country, by its two-letter code: for "RU" Europe/Moscow, Europe/Kirov,
 * Asia/Tomsk and the rest. None for what is no country.
 */
function zonesOf(country: unknown): string[] {
  if (typeof country !== 'string' || !/^[A-Za-z]{2}$/.test(country)) return [];
  /**
   * (The list of a locale's time zones is newer than the library these programs are checked against
   * (es2024), which knows it in neither of its forms: so both are said here.)
   */
  const locale: Intl.Locale & {getTimeZones?: () => string[]|undefined, timeZones?: string[]} = new Intl.Locale('und', { region: country.toUpperCase() });
  // (the list was a property before it became a method: Node 20 has the one, Node 24 the other)
  const zones = typeof locale.getTimeZones === 'function' ? locale.getTimeZones() : locale.timeZones;
  return Array.isArray(zones) ? zones : [];
}

const MINUTE_MS = 60e3;

/**
 * How many minutes the clock of a time zone is ahead of UTC at a moment; null for what is no zone.
 * @param at epoch milliseconds
 */
function offsetOf(zone: unknown, at: number): number|null {
  // (asked without a zone, the formatter would answer for this computer's own)
  if (typeof zone !== 'string') return null;
  let parts;
  try {
    const clock = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
    parts = clock.formatToParts(new Date(at));
  } catch (err) {
    if (err instanceof RangeError) return null; // no such zone, or no such moment
    throw err;
  }
  // (the clock was asked for each of the parts that are read here: it gives every one of them)
  const shown = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find(part => part.type === type)!.value);
  const there = Date.UTC(shown('year'), shown('month') - 1, shown('day'), shown('hour'), shown('minute'));
  return Math.round((there - Math.floor(at / MINUTE_MS) * MINUTE_MS) / MINUTE_MS);
}

/**
 * Whether two time zones show the same time all the year round: now, in the middle of the winter
 * and in the middle of the summer (zones that agree in one season can part in the other).
 * @param now epoch milliseconds
 */
function sameClock(one: unknown, other: unknown, now: number): boolean {
  if (typeof one !== 'string' || typeof other !== 'string') return false;
  const year = new Date(now).getUTCFullYear();
  return [now, Date.UTC(year, 0, 15, 12), Date.UTC(year, 6, 15, 12)].every(at => {
    const offset = offsetOf(one, at);
    return offset !== null && offset === offsetOf(other, at);
  });
}

/** Cities that zones still call by an old name, by the name they have now: what the geocoder finds them by. */
const RENAMED = new Map([
  ['Calcutta', 'Kolkata'], ['Saigon', 'Ho Chi Minh City'], ['Kiev', 'Kyiv'], ['Katmandu', 'Kathmandu'],
  ['Rangoon', 'Yangon'], ['Godthab', 'Nuuk'], ['Faeroe', 'Torshavn'], ['Dacca', 'Dhaka'], ['Thimbu', 'Thimphu'],
  ['Asmera', 'Asmara'], ['Ulan Bator', 'Ulaanbaatar'], ['Zaporozhye', 'Zaporizhzhia'], ['Uzhgorod', 'Uzhhorod'],
  ['Chungking', 'Chongqing'], ['Ujung Pandang', 'Makassar'], ['Truk', 'Weno'], ['Ponape', 'Palikir'],
]);

/**
 * The city a time zone is named after: "Asia/Tomsk" -> "Tomsk", "America/Argentina/Buenos_Aires"
 * -> "Buenos Aires", "Asia/Calcutta" -> "Kolkata". null for a zone that is no place ("UTC", "Etc/GMT+3").
 */
function cityOfZone(zone: unknown): string|null {
  if (typeof zone !== 'string') return null;
  const parts = zone.split('/');
  if (parts.length < 2 || parts[0] === 'Etc') return null;
  const city = parts[parts.length - 1].replace(/_/g, ' ').trim();
  if (!/^[A-Za-z][A-Za-z .'-]*$/.test(city)) return null;
  return RENAMED.get(city) || city;
}

export { systemZone, zoneName, sameZone, zonesOf, offsetOf, sameClock, cityOfZone };
