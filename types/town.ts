/**
 * The town's own reading of fact sheets and its wording, as the relay loads them (relay/town.ts):
 * these are modules of the page, so that the bot and the town say the same of the same sheet.
 */
export interface Town {
  presence: typeof import('../public/js/sim/presence.ts');
  text: typeof import('../public/js/ui/text.ts');
  weather: typeof import('../public/js/sim/weather.ts');
  daybook: typeof import('../public/js/sim/daybook.ts');
  /** the timing of an agent's day as the page has it for real sessions */
  tiers: (typeof import('../public/js/config.ts'))['TIERS']['live'];
}

/** What a session's sheet comes to at a moment: the page's reading of it (sim/presence.ts `derivePresence`). */
export type Presence = ReturnType<Town['presence']['derivePresence']>;

/** A limit of the account as it stands at a moment (sim/presence.ts `limitAt`). */
export type LimitNow = NonNullable<ReturnType<Town['presence']['limitAt']>>;
