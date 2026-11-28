/**
 * The sign on the roof of the office: what it has to say. A piece of news goes before everything
 * and stays for a few seconds; otherwise the name of the town takes turns with the weather, when it
 * is known, and with the limit of the account that holds the town up, while one does.
 * Pure: world/liveprops.ts draws it.
 */

/** How long the sign shows a piece of news before it goes back to its turns. */
const HEADLINE_SECONDS = 3.5;

/** How many seconds each thing the sign shows in turn stays on it. */
const SIGN_TURN = { name: 8, weather: 4, limit: 3 };

export class RoofSign {
  declare clock: number;
  declare headline: {text: string, until: number}|null;

  constructor() {
    /** seconds this sign has been running */
    this.clock = 0;
    /** the piece of news on it: { text, until } on that clock; null before the first */
    this.headline = null;
  }

  /** Puts a line of news on the sign for a few seconds. */
  announce(text: string, seconds: number = HEADLINE_SECONDS) {
    this.headline = { text, until: this.clock + seconds };
  }

  /** @param dt seconds since the last call */
  update(dt: number) {
    this.clock += dt;
  }

  /** The news that is on the sign now; null when it has none, or none that is still news. */
  get news(): string|null {
    return this.headline && this.clock < this.headline.until ? this.headline.text : null;
  }
}

/**
 * One of the things the sign shows in turn: the name of the town (`text` is null for it), the weather, a
 * line about the limit that holds the town up.
 */
type SignTurn = {kind: 'name'|'weather'|'limit', text: string|null};

/**
 * What the sign shows at the moment `t`, when it has no news.
 * @param t seconds
 * @param scene the weather as the sign words it,
 *        and the lines about the limit that holds the town up
 * @returns `text` is null for the name of the town
 */
export function signAt(t: number, { weatherSign, limitSign }: {weatherSign: string|null, limitSign: string[]|null}): SignTurn {
  const turns: SignTurn[] = [{ kind: 'name', text: null }];
  if (weatherSign) turns.push({ kind: 'weather', text: weatherSign });
  for (const text of limitSign || []) turns.push({ kind: 'limit', text });
  const into = t % turns.reduce((sum, turn) => sum + SIGN_TURN[turn.kind], 0);
  let end = 0;
  for (const turn of turns) {
    end += SIGN_TURN[turn.kind];
    if (into < end) return turn;
  }
  return turns[0]; // (a moment before the sign was switched on)
}
