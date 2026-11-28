/**
 * The relay and the computer it runs on.
 *
 * A person who has a bot of their own runs the relay, the tunnel and the collector on one computer.
 * The program that sets that computer up (the «Подключение» window of the local town:
 * server/setup.ts) speaks to the relay here, to learn how the bot stands and to tie the computer to
 * its person:
 *
 *   - the relay makes a link to its bot that carries a word of the moment: t.me/<bot>?start=<word>;
 *   - the person opens the link and presses Start: whoever sends that word is the person of this
 *     computer (the word is spent by it, and another is made);
 *   - the setting-up program takes, once, what the collector of this computer needs: that person's code.
 *
 * Who may ask: whoever has the token of the bot. The key is made of the token, so the two programs
 * need nothing else in common; and whoever has the token can sign in as anybody anyway.
 */

import crypto from 'crypto';

/** How a request says that it is one of this computer's: "Authorization: Local <key>". */
const SCHEME = 'Local ';

/** A name of a person is shown in a window: it is kept short, whatever Telegram hands over. */
const NAME_MAX = 64;

/** The key the programs of this computer speak to its relay by. */
const localKey = (botToken: string) => crypto.createHmac('sha256', botToken).update('agentograd: this computer').digest('base64url');

/** What a request of this computer's carries in its Authorization header. */
const localAuthorization = (botToken: string) => `${SCHEME}${localKey(botToken)}`;

/** Whether two texts are the same, found out in a time that does not tell how much of them is. */
function same(given: string, wanted: string) {
  const [a, b] = [Buffer.from(String(given)), Buffer.from(wanted)];
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** A text of a person as it is kept: a string of some length, or nothing. */
const kept = (text: unknown) => (typeof text === 'string' && text.trim() ? text.trim().slice(0, NAME_MAX) : null);

function createLocal({ botToken }: {botToken: string}) {
  const authorization = localAuthorization(botToken);
  const newWord = () => crypto.randomBytes(18).toString('base64url');
  let word = newWord();
  /** who sent the word, until that is taken: { id, name, username } */
  let claimed: {id: string, name: string|null, username: string|null}|null = null;

  return {
    /** @param header the Authorization header of a request @returns whether it is one of this computer's */
    allows: (header: unknown): boolean => typeof header === 'string' && same(header, authorization),

    /** The word of the moment: what the link to the bot carries. */
    get word() {
      return word;
    },

    /**
     * Somebody has pressed Start with a word.
     * @param sent the word
     * @param from who, as Telegram names them
     * @returns whether it was the word of the moment: then they are the person of this computer
     */
    claim(sent: unknown, from: {id: number, first_name?: unknown, username?: unknown}): boolean {
      if (typeof sent !== 'string' || !same(sent, word)) return false;
      claimed = { id: String(from.id), name: kept(from.first_name), username: kept(from.username) };
      word = newWord();
      return true;
    },

    /** @returns who claimed the computer; handed over once */
    take(): {id: string, name: string|null, username: string|null}|null {
      const person = claimed;
      claimed = null;
      return person;
    },
  };
}

export { createLocal, localAuthorization };
