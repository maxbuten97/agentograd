/**
 * What a server tells its page with every message of the stream (`event: state`): the town's own
 * server (server.ts `payload`) and the relay (relay.ts `openStream`, with what relay/hub.ts `view`
 * knows of the person's computers). Read by the page (public/js/data/stream.ts).
 */

import type { Sheet, DayReport, Weather } from './facts.ts';

export interface StreamState {
  /** the clock the timestamps of the sheets are measured against */
  serverTime: number;
  /**
   * the sheets of the sessions and of their helpers (from the relay: with what a sheet gets on its way
   * there, `Fact` of facts.d.ts, none of which the page reads)
   */
  agents: Sheet[];
  /** what every session did today */
  day: DayReport | null;
  /** the weather of the town's city, when it is known */
  weather: Weather | null;
  /** the name of that city, where it is told */
  place: string | null;
  /** from the relay alone: whether the person's computer reports now, and when it last did (null: it never has) */
  collector?: { online: boolean; seenAt: number | null };
  /** from the relay alone: what the person has set there, and whether the bot may write to them */
  settings?: { notify: boolean; botCanWrite: boolean };
}
