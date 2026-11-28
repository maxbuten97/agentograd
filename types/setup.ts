/**
 * What the town tells its page of how this computer is set up: the answer to GET /api/setup, and to
 * every change made in the «Настройки» window. Made by server/setup.ts (`state`), read by the page
 * (public/js/ui/setup.ts, setuptext.ts). Never a secret: not the token, not the code.
 */

/**
 * Whom the collector of this computer reports to: the relay of this computer — on whose behalf, as far
 * as that is known, and whether it is reporting now (null: the relay does not say) — or a relay
 * elsewhere, by its address.
 */
export type SetupComputer =
  | { where: 'here'; person: { name: string | null; username: string | null } | null; online: boolean | null }
  | { where: 'elsewhere'; server: string | null };

/** The Telegram side of the town. */
export interface SetupTelegram {
  /** where the token of the bot comes from: there is none, the file of secrets, or the environment (not the window's to change) */
  token: 'none' | 'file' | 'environment';
  /** what is the matter with the settings of the Telegram side */
  trouble: string | null;
  /** how the bot stands, as its relay tells ('starting', 'polling', 'retrying', 'bad-token'); null when the relay does not answer */
  bot: { state: string; username: string | null } | null;
  /** the address Telegram opens the town at, when the relay has one */
  address: string | null;
  /** the link that ties this computer to whoever presses Start by it: while the bot answers and the computer is tied to nobody */
  link: string | null;
  /** null: the collector reports to nobody */
  computer: SetupComputer | null;
}

/** What the collector of this computer sends, and takes. */
export interface SetupSending {
  detail: 'none' | 'names' | 'full';
  digest: boolean;
  showCity: boolean;
  /**
   * letters to the agents: whether the person has them on (`wanted`), whether the sessions do get them
   * now (`on`), why that cannot be told, when it cannot (`trouble`), and whether a letter is the
   * person's own word
   */
  letters: { wanted: boolean; on: boolean; trouble: string | null; ownWord: boolean };
  /** whether the questions of the agents are put to the person in Telegram as well */
  questions: boolean;
}

export interface SetupState {
  /** in the answer to GET: what a request that changes something has to carry */
  key?: string;
  /** in the answer to a change: what the town says of it */
  said?: string;
  /** what is the matter with the settings file, when it cannot be read */
  trouble: string | null;
  /**
   * whose weather the town has: none (switched off, or the place cannot be found), of the city the
   * person named, or of the place the program found by itself (`by`: how it was found); `place` is the
   * name of the place once it is found, `known`: whether its weather has come
   */
  weather: { mode: 'off' | 'none' | 'named' | 'auto'; city: string | null; place: string | null; by: string | null; known: boolean };
  telegram: SetupTelegram;
  sending: SetupSending;
  /** how the keeper's programs stand ({ server: 'running', tunnel: 'refused', … }); null: no keeper runs them */
  programs: Record<string, string> | null;
}
