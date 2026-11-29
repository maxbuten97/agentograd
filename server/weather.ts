/**
 * The weather of the place the town stands in.
 *
 * It is asked from Open-Meteo (open-meteo.com: free, no key, no account). Where the town stands is
 * said in one of three ways:
 *   - the person names the city (`--city`);
 *   - otherwise the program finds it out: the city the computer's internet address is registered in
 *     (asked from ipwho.is, see server/whereabouts.ts), when that city lies in the time zone of the
 *     computer's clock; and when it does not (a VPN), or the address service is silent, the city the
 *     time zone is named after ("Asia/Tomsk": Tomsk);
 *   - `--no-city`: no weather at all, and nothing is asked from anybody.
 * What leaves the computer: a question to the address service (it sees the address the question
 * comes from, as any site does); the name of a city, when the place is found by name (once); and the
 * coordinates of the place, to a hundredth of a degree (every ten minutes). The answer is reduced to
 * the few things the town shows. A relay gets the weather alone, and the name of the city only when
 * the person said so (the collector's `--show-city`); the coordinates go nowhere else.
 */

import { failureReason } from './fetchFailure.ts';
import { readSettings, saveSettings } from './settings.ts';
import { systemZone, cityOfZone } from './zone.ts';
import { whereabouts, ADDRESS_URL, ADDRESS_SOURCE } from './whereabouts.ts';
import { SOURCE, readWeather, placeIn, samePlace, usablePlace, forecastUrl, geocodingUrl } from './forecast.ts';
import type { Weather } from '../types/facts.ts';

/** The service renews its "current" values every fifteen minutes. */
const REFRESH_MS = 10 * 60e3;
/** After a failure the next try comes sooner, then later and later up to the usual pace. */
const FIRST_RETRY_MS = 30e3;
const TIMEOUT_MS = 10000;
/** An answer older than this says nothing about the weather now. */
const STALE_MS = 2 * 3600e3;
/** How often the address service is asked where the computer is: a laptop is carried from city to city. */
const ADDRESS_EVERY_MS = 3 * 3600e3;
/** The weather does not wait long for the address service: without its answer the place is found the other way. */
const ADDRESS_TIMEOUT_MS = 5000;

type Place = import('./forecast.ts').Place;

/**
 * How a place was found: 'city' — by the name the person gave; 'address' — by the computer's
 * internet address; 'zone' — by the name of its time zone.
 */
type FoundBy = 'city'|'address'|'zone';

/** The service has no place of that name: asking again cannot help. */
class PlaceNotFound extends Error {}

/** The service did not answer, or answered something that holds no weather: worth another try later. */
class Unavailable extends Error {}

/** The service did answer, with a refusal or with something that cannot be read: it is there, and has nothing for us now. */
class Refused extends Unavailable {}

/**
 * Keeps the weather of the town's place current. The place is the city the person named; or, with
 * a `zone` given, the one the program finds out by itself: by the computer's internet address when
 * that can be believed, otherwise by the name of the zone.
 */
class WeatherWatch {
  declare city: string;
  declare zone: string | null;
  declare place: Place | null;
  declare by: FoundBy;
  declare onPlace: (place: Place, by: FoundBy) => void;
  declare fetch: typeof globalThis.fetch;
  declare log: (line: string) => void;
  declare clock: () => number;
  declare report: Weather|null;
  declare fetchedAt: number;
  declare failing: boolean;
  declare retryMs: number;
  declare askAddressAt: number;
  declare elsewhere: string|null;
  declare zoneHasNoCity: boolean;
  declare notFound: boolean;
  declare timer: NodeJS.Timeout | null;
  declare stopped: boolean;

  /**
   * @param options.city what the person called the place, or the city of the time zone
   * @param options.zone the time zone of the computer's clock, when the person named no
   *        city: the place is found out by the program, and must lie in this zone
   * @param options.place where it is, when that is known from an earlier run
   * @param options.by how that place was found
   * @param options.onPlace called when the place has been found, and
   *        again when the computer turns out to be in another one
   */
  constructor({ city, zone = null, place = null, by = zone === null ? 'city' : 'zone', onPlace = () => {}, fetch = globalThis.fetch, log = console.log, clock = Date.now }: {
    city: string;
    zone?: string|null;
    place?: Place|null;
    by?: FoundBy;
    onPlace?: (place: Place, by: FoundBy) => void;
    fetch?: typeof globalThis.fetch;
    log?: (line: string) => void;
    clock?: () => number;
  }) {
    this.city = city;
    this.zone = zone;
    this.place = place;
    /** how the place was found (of no meaning while there is no place) */
    this.by = by;
    this.onPlace = onPlace;
    this.fetch = fetch;
    this.log = log;
    this.clock = clock;
    this.report = null;
    this.fetchedAt = 0;
    /** the service is not answering: said once when it begins and once when it ends */
    this.failing = false;
    this.retryMs = FIRST_RETRY_MS;
    /** when the address service is asked next (it is asked only when the person named no city) */
    this.askAddressAt = 0;
    /** the city the address service named last that the computer cannot be in by its clock: said once, not at every asking */
    this.elsewhere = null;
    /** the weather service knows no city by the name of the time zone: it is not asked for one again */
    this.zoneHasNoCity = false;
    /** the weather service knows no city by the name the person gave: there will be no weather until another is given */
    this.notFound = false;
    this.timer = null;
    this.stopped = false;
  }

  /** @returns the weather now; null while it is not known or the last answer is too old */
  current(now: number): Weather|null {
    return this.report && now - this.fetchedAt <= STALE_MS ? this.report : null;
  }

  /** Asks now, and again and again for as long as the program runs. */
  start() {
    this.cycle().catch(err => {
      // a fault in this module must not take the town down with it: it is reported, and the weather stays unknown
      console.error('[agentograd] погода: сбой, больше не запрашивается.', err);
    });
    return this;
  }

  async cycle() {
    const wait = await this.refresh();
    if (wait === null || this.stopped) return;
    this.timer = setTimeout(() => this.start(), wait);
    this.timer.unref(); // a pending question about the weather keeps no program alive
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  /** @returns what the service answered, as it was parsed: whatever it sent */
  async getJson(url: string, timeoutMs: number = TIMEOUT_MS): Promise<unknown> {
    let response;
    try {
      response = await this.fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      throw new Unavailable(failureReason(err));
    }
    if (!response.ok) throw new Refused(`ответ ${response.status}`);
    try {
      return await response.json();
    } catch (err) {
      throw new Refused('ответ не разобрать');
    }
  }

  /**
   * Asks the address service where the computer is, and moves the town there when the answer can
   * be believed (see server/whereabouts.ts). An answer that cannot, or no answer at all, changes
   * nothing: the town stays where it is, or its place is found by the time zone.
   * A service that is silent is asked again at the next round; one that answers, whatever it
   * answers (a refusal too), is asked again only hours later.
   */
  async askAddress() {
    let answer;
    try {
      // (the address service is asked only where there is a zone to check its answer by: see `refresh`)
      answer = whereabouts(await this.getJson(ADDRESS_URL, ADDRESS_TIMEOUT_MS), this.zone!, this.clock());
    } catch (err) {
      if (!(err instanceof Unavailable)) throw err;
      if (err instanceof Refused) this.askAddressAt = this.clock() + ADDRESS_EVERY_MS;
      return;
    }
    this.askAddressAt = this.clock() + ADDRESS_EVERY_MS;
    const elsewhere = answer && answer.elsewhere ? answer.elsewhere : null;
    if (elsewhere && elsewhere !== this.elsewhere) {
      this.log(`Погода: по интернет-адресу компьютер в городе «${elsewhere}», а его часы идут по поясу ${this.zone}. Похоже на VPN: адресу не верю.`);
    }
    this.elsewhere = elsewhere;
    if (!answer || !answer.place) return;
    // (the place known already, named once more: it stays as it is, and is now known by the address)
    const known = this.place && samePlace(this.place, answer.place);
    if (!known || this.by !== 'address') this.setPlace(known ? this.place! : answer.place, 'address');
  }

  /** @param place @param by */
  setPlace(place: Place, by: FoundBy) {
    // (a watch that was stopped while it was asking has nothing to say any more: another has its town now)
    if (this.stopped) return;
    // the weather of another place is not the weather of this one
    if (this.place && this.place !== place) this.report = null;
    this.place = place;
    this.by = by;
    this.onPlace(place, by);
  }

  /**
   * One round: finds the place when it is not known yet (or may have changed), then asks for its weather.
   * @returns milliseconds until the next round; null when there is no use in one
   */
  async refresh(): Promise<number|null> {
    try {
      if (this.zone !== null && this.clock() >= this.askAddressAt) await this.askAddress();
      if (!this.place && !this.zoneHasNoCity) {
        const [, ...within] = this.city.split(',');
        const place = placeIn(await this.getJson(geocodingUrl(this.city)), within.join(','), this.zone);
        if (!place) throw new PlaceNotFound();
        this.setPlace(place, this.zone === null ? 'city' : 'zone');
      }
      // (no place yet, and only the address service can still tell one: it is asked again in its time)
      if (!this.place) return REFRESH_MS;
      const report = readWeather(await this.getJson(forecastUrl(this.place)), this.place);
      if (!report) throw new Unavailable('в ответе нет погоды');
      if (this.failing) this.log(`Погода: ${SOURCE} снова отвечает.`);
      this.report = report;
      this.fetchedAt = this.clock();
      this.failing = false;
      this.retryMs = FIRST_RETRY_MS;
      return REFRESH_MS;
    } catch (err) {
      if (err instanceof PlaceNotFound) {
        if (this.zone === null) {
          this.notFound = true;
          if (!this.stopped) this.log(`Погода: город «${this.city}» не найден на ${SOURCE}. Проверьте название или уточните страну: --city "Город, Страна".`);
          return null;
        }
        // The name of the zone gave no city, but the program has another way to find the place: the
        // address service is asked again in its time (a VPN is switched off, a silent service answers).
        this.log(`Погода: по часовому поясу ${this.zone} город не определился. Назовите свой: --city "Город".`);
        this.zoneHasNoCity = true;
        return REFRESH_MS;
      }
      if (!(err instanceof Unavailable)) throw err;
      if (!this.failing) this.log(`Погода: нет ответа от ${SOURCE} (${err.message}). Городок работает и без неё; спрошу ещё.`);
      this.failing = true;
      const wait = this.retryMs;
      this.retryMs = Math.min(this.retryMs * 2, REFRESH_MS);
      return wait;
    }
  }
}

/**
 * Starts watching the weather of this computer's town. Where the town is, is said in this run
 * (`asked`) or was said in an earlier one (the settings file), as one of three:
 *   city: "<name>"   the city the person named;
 *   city: false      no weather (`--no-city`);
 *   no city          the program finds the place out: by the internet address, or by the time zone.
 * A place, once found, is remembered with what it was found for (the named city, or the time zone)
 * and how. A named city is not looked up again; a place the program found is checked against the
 * address service at every start and a few times a day. `--city auto` finds it out anew.
 * @param asked see server/args.ts cityAsked
 * @returns null when there is to be no weather: then nothing is asked from anybody
 */
function openWeather(asked: {city: string|null, auto: boolean, forget: boolean}, { fetch = globalThis.fetch, log = console.log, zone = systemZone() }: {fetch?: typeof globalThis.fetch, log?: (line: string) => void, zone?: string} = {}): WeatherWatch|null {
  const saved = readSettings();
  const remember = (changes: Record<string, unknown>) => {
    try {
      saveSettings(changes);
    } catch (err) {
      // the weather of this run does not depend on the file: only the next run will not know
      log(`Погода: не удалось сохранить настройку (${(err as Error).message}).`);
    }
  };
  if (asked.forget) {
    if (saved.city !== false || saved.place !== undefined) remember({ city: false, place: null });
    log('Погода выключена: ничего не запрашивается. Включить: --city "Город" или --city auto.');
    return null;
  }
  // The program can find the place by itself only where the clock is set to the zone of some place:
  // a clock set to UTC names no city, and leaves nothing to check an address by.
  const canFind = cityOfZone(zone) !== null;
  const nowhere = `Погода: по часовому поясу ${zone} город не определить.`;
  // (asked to find it anew where it cannot be found: what was said before stays as it was)
  const auto = asked.auto && canFind;
  if (asked.auto && !canFind) log(`${nowhere} С --city auto здесь ничего не изменится: назовите город, --city "Город".`);
  // (found anew: neither the city named before nor the place found before is kept)
  if (auto && (saved.city !== undefined || saved.place !== undefined)) remember({ city: null, place: null });
  const named = asked.city || (!auto && typeof saved.city === 'string' && saved.city ? saved.city : null);
  if (!named && !auto && saved.city === false) return null;

  const city = named || cityOfZone(zone);
  if (!city) {
    if (!asked.auto) log(`${nowhere} Назовите свой: --city "Город".`);
    return null;
  }
  const found = named ? `city:${named}` : `zone:${zone}`;
  const kept = !auto && usablePlace(saved.place) && saved.place.for === found ? saved.place : null;
  const place = kept ? { name: kept.name, latitude: kept.latitude, longitude: kept.longitude } : null;
  const by: FoundBy = named ? 'city' : kept && kept.by === 'address' ? 'address' : 'zone';
  const HOW = {
    city: `по данным ${SOURCE}. Другой город: --city "Город, Страна"; без погоды: --no-city.`,
    address: `город определён по интернет-адресу (${ADDRESS_SOURCE}), погода по данным ${SOURCE}. Не тот город: --city "Город"; без погоды: --no-city.`,
    zone: `город часового пояса, по данным ${SOURCE}. Свой город: --city "Город"; без погоды: --no-city.`,
  };
  const announce = (where: Place, how: FoundBy) => log(`Погода: ${where.name} — ${HOW[how]}`);
  if (place) announce(place, by);
  return new WeatherWatch({
    city,
    zone: named ? null : zone,
    place,
    by,
    fetch,
    log,
    onPlace: (where, how) => {
      announce(where, how);
      remember({ ...(named ? { city: named } : {}), place: { ...where, for: found, by: how } });
    },
  }).start();
}

export { openWeather, WeatherWatch, REFRESH_MS, STALE_MS, ADDRESS_EVERY_MS };
