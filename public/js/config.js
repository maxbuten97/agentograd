/** Tunables of the dramatisation: how transcript facts and elapsed time turn into a life in the town. */

const MIN = 60e3;

/**
 * How long after the last sign of activity an agent stays in each stage of its day.
 * The demo compresses the same day into about a minute.
 */
export const TIERS = {
  live: {
    /** coffee in the office lounge after a finished turn */
    breakMs: 3 * MIN,
    /** then own affairs in town */
    leisureMs: 25 * MIN,
    /** then at home, awake; after this, asleep */
    sleepMs: 120 * MIN,
    /** a turn with no transcript activity for this long is no longer treated as running */
    staleTurnMs: 20 * MIN,
    /** a file edit or read normally takes milliseconds: pending this long, it is probably waiting for approval */
    blockedHintMs: 15e3,
    /** how often an idle agent moves to another spot */
    wanderMs: [50e3, 120e3],
    /** how long the "done" check mark shows before the coffee cup */
    doneFlashMs: 8e3,
    /** how long a resident works on one picture at the easel, and how long it stands finished before the next */
    paintMs: 90e3,
    admireMs: 20e3,
  },
  demo: {
    breakMs: 10e3,
    leisureMs: 34e3,
    sleepMs: 58e3,
    staleTurnMs: 20 * MIN,
    blockedHintMs: 15e3,
    wanderMs: [9e3, 15e3],
    doneFlashMs: 4e3,
    paintMs: 12e3,
    admireMs: 4e3,
  },
};

/**
 * The timing of an agent's day: how long each of its stages lasts (the fields of TIERS.live, above).
 * @typedef {typeof TIERS.live} Tiers
 */

/**
 * The hours of the town's own day at which its sun rises and sets: the sky is painted by this clock
 * (gfx/sky.js). Where the real sunrise and sunset are known, real time is mapped onto it (sim/weather.js).
 */
export const DAYLIGHT = { sunrise: 6, sunset: 19.5 };

/**
 * For how long after it was observed a weather report is taken for the weather now. The server
 * sends a new one every quarter of an hour or so and keeps the last for two hours when the weather
 * service is silent; what is older than this was left behind by a stream that stopped.
 */
export const WEATHER_FRESH_MS = 3 * 3600e3;

/** A work mode must last this long before the agent walks to its room instead of staying at the desk. */
export const SETTLE_MS = { archive: 4500, server: 4500, comms: 2500, board: 2500, dispatch: 2500 };

/** pixels per second */
export const SPEED = {
  walk: 42,
  /** hurrying to work */
  run: 88,
  bot: 50,
  /** routes longer than this are run, not walked, when work is waiting */
  hurryBeyond: 90,
};

/** Screen layout in game pixels: the status panel at the bottom, the street strip above it. */
export const LAYOUT = {
  panelH: 48,
  streetH: 30,
  /** smallest view height at which the roof-top sign still fits above the street */
  minViewH: 280,
  /** the narrowest view the interface still works in: accepted to reach 2x magnification */
  minViewW: 180,
  /** magnifications above 2x are chosen only while the view stays at least this wide */
  comfortViewW: 260,
};

export const PREFS_KEY = 'agentograd.prefs.v1';
