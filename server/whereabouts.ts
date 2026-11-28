/**
 * Where this computer is, as far as its internet address tells.
 *
 * Asked from ipwho.is (free, no key, no account). Nothing of ours is sent with the question: the
 * service sees the address the request comes from, as any site does, and names the city that
 * address is registered in.
 *
 * An address says where the connection comes out, and that is not always where the computer
 * stands: behind a VPN it is the city of the VPN's server. The computer's own clock is the check.
 * The answer is believed only when the computer can be standing there by its clock: the country of
 * the address keeps the time zone the clock is set to, and the city shows the same time as that zone
 * all the year round. (See server/zone.ts for why the name of the zone alone will not do.)
 */

import { cutAt } from './text.ts';
import { sameZone, zonesOf, sameClock } from './zone.ts';
import type { Place } from './forecast.ts';

/**
 * What an answer of the address service comes to: the city of the address as a place of the weather,
 * or the name of that city alone where the computer cannot be standing in it. One of the two, never both.
 */
type Whereabouts = {place: Place, elsewhere?: undefined} | {elsewhere: string, place?: undefined};

const ADDRESS_SOURCE = 'ipwho.is';
/** (only what is read below is asked for: the answer does not even repeat the address) */
const ADDRESS_URL = `https://${ADDRESS_SOURCE}/?lang=ru&fields=success,message,city,region,country,country_code,latitude,longitude,timezone.id`;

/**
 * Whether something is a record of JSON (and no list of it). What is in one is whatever the service
 * sent: every field is looked at where it is read — by checks the compiler does not follow
 * (`Number.isFinite`), so to the compiler a field is of any type.
 */
const isRecord = (value: unknown): value is Record<string, any> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
/** A part of a place's name as a service gives it: some text of a sensible length, or nothing. */
const named = (value: unknown) => (typeof value === 'string' && value.trim() ? cutAt(value.trim(), 60) : null);

/**
 * Reads an answer of the address service.
 * @param body the answer
 * @param zone the time zone the computer's clock is set to
 * @param now epoch milliseconds: the clocks are compared as they go this year
 * @returns
 *          `place`: the city of the address, when the computer can be standing there by its clock;
 *          `elsewhere`: the name of the city of the address, when it cannot;
 *          null when the answer names no city, or does not say what is needed to check it
 */
function whereabouts(body: unknown, zone: string, now: number = Date.now()): Whereabouts|null {
  if (!isRecord(body) || body.success === false) return null;
  const city = named(body.city);
  const there = isRecord(body.timezone) ? body.timezone.id : null;
  const { latitude, longitude, country_code: country } = body;
  if (!city || typeof there !== 'string' || typeof country !== 'string' || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  const name = [...new Set([city, named(body.region), named(body.country)].filter(Boolean))].join(', ');
  const canBeThere = zonesOf(country).some(theirs => sameZone(theirs, zone)) && sameClock(there, zone, now);
  if (!canBeThere) return { elsewhere: name };
  // a hundredth of a degree is about a kilometre: all a forecast needs
  return { place: { name, latitude: Math.round(latitude * 100) / 100, longitude: Math.round(longitude * 100) / 100 } };
}

export { whereabouts, ADDRESS_URL, ADDRESS_SOURCE };
