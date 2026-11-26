/**
 * The town's own reading of fact sheets and its wording, as the relay loads them (relay/town.js):
 * these are modules of the page, so that the bot and the town say the same of the same sheet.
 */
export interface Town {
  presence: typeof import('../public/js/sim/presence.js');
  text: typeof import('../public/js/ui/text.js');
  weather: typeof import('../public/js/sim/weather.js');
  daybook: typeof import('../public/js/sim/daybook.js');
  /** the timing of an agent's day as the page has it for real sessions */
  tiers: (typeof import('../public/js/config.js'))['TIERS']['live'];
}

/** What a session's sheet comes to at a moment: the page's reading of it (sim/presence.js `derivePresence`). */
export type Presence = ReturnType<Town['presence']['derivePresence']>;

/** A limit of the account as it stands at a moment (sim/presence.js `limitAt`). */
export type LimitNow = NonNullable<ReturnType<Town['presence']['limitAt']>>;
