/**
 * What the relay remembers between restarts: who registered, and its signing key.
 * Agent activity is never written to disk. (Beside this, the relay writes down which of the bot's
 * latest messages was about which session, by their names alone: relay/threads.ts.)
 *
 *   <dataDir>/users.json   { "<telegram user id>": { generation, notify, started, createdAt, silentSince? } }
 *   <dataDir>/secret.key   key that signs collector codes
 *
 * `silentSince` stands only while the bot cannot get through to the person, or could not and has
 * not told them yet what they missed: the moment that began, and nothing of what was missed.
 *
 * Of a person who has removed themself (/stop in the bot) nothing is kept: their entry goes whole,
 * the id with it. The code they had stays void all the same, should they come back: see `firstGeneration`.
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { isRecord, isNumber } from '../server/record.ts';
import { isGeneration } from './codes.ts';

/** What the relay keeps of a person. */
interface User {
  /**
   * which of the codes they were given is the one that counts (relay/codes.ts): a code of any other
   * generation is void. It is the store's own to move, and it never comes to a number the person
   * has had before: it begins at `firstGeneration`, and moves on by `nextGeneration`
   */
  generation: number;
  /** whether they want the bot to tell them of their agents */
  notify: boolean;
  /** whether they have started the bot (it may write to nobody else) */
  started: boolean;
  createdAt: number;
  /**
   * since when what the bot says may not have reached them: Telegram could not be reached from here
   * (relay/bot.ts). It stands until they have been told what they missed; there is none while the
   * bot gets through to them
   */
  silentSince?: number;
}

/** What of a person is set from outside; the rest is the store's own to keep. */
type Settings = Pick<User, 'notify'|'started'>;

/**
 * Where the generations of a person begin: `from` a million, `below` 2^48, drawn at random anew
 * for everybody the relay registers.
 *
 * A code is void for good once its person has replaced it, or has removed themself. So one who
 * comes back must not be given a generation of their earlier stay — and of that stay nothing is
 * kept to look one up in. Drawn out of so many numbers (about 2.8·10^14), the generations of two
 * stays do not meet: for a person who has had a hundred codes, once in some three million million
 * returns.
 *
 * And none begins below a million: generations used to begin at 1, and no code was ever taken with
 * one of more than six digits. So a code that was handed out in those days is not met again at all,
 * whoever comes back, and whenever they left.
 */
const FIRST = { from: 1e6, below: 2 ** 48 };
const firstGeneration = () => crypto.randomInt(FIRST.from, FIRST.below);

class Store {
  declare dir: string;
  declare file: string;
  declare users: Map<string, User>;
  declare saveTimer: NodeJS.Timeout | null;

  constructor(dataDir: string) {
    this.dir = dataDir;
    this.file = path.join(dataDir, 'users.json');
    fs.mkdirSync(dataDir, { recursive: true });
    this.users = new Map();
    this.saveTimer = null;
    if (fs.existsSync(this.file)) this.load();
  }

  /**
   * A user list that cannot be read, or holds something else, is a reason to stop: starting
   * empty would lose everybody at the next save.
   */
  load() {
    // (what the file holds is whatever was written there: of no known type until it is looked at)
    const parsed: unknown = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    if (!isRecord(parsed)) throw new Error(`${this.file}: ожидается список пользователей, а не ${JSON.stringify(parsed).slice(0, 40)}`);
    for (const [id, user] of Object.entries(parsed)) {
      if (!/^\d+$/.test(id) || !isRecord(user) || !isGeneration(user.generation)
        || typeof user.notify !== 'boolean' || typeof user.started !== 'boolean' || !isNumber(user.createdAt)
        || !(user.silentSince === undefined || isNumber(user.silentSince))) {
        throw new Error(`${this.file}: запись "${id}" не похожа на пользователя`);
      }
      this.users.set(id, {
        generation: user.generation, notify: user.notify, started: user.started, createdAt: user.createdAt,
        // (kept only while it stands: a person the bot gets through to has no such moment)
        ...(user.silentSince === undefined ? {} : { silentSince: user.silentSince }),
      });
    }
  }

  /** The key that signs collector codes; created on first start. */
  secret() {
    const file = path.join(this.dir, 'secret.key');
    if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
    const key = fs.readFileSync(file, 'utf8').trim();
    // an empty or cut-off key would sign codes that anybody could make up
    if (!/^[0-9a-f]{64}$/.test(key)) {
      throw new Error(`${file} не похож на ключ подписи (ожидаются 64 шестнадцатеричных знака). Удалите файл, и сервер создаст новый ключ; все выданные коды при этом перестанут действовать.`);
    }
    return Buffer.from(key, 'hex');
  }

  get(userId: string) {
    return this.users.get(userId) || null;
  }

  /**
   * Registers a person on first contact. One who has removed themself and comes back is registered
   * like anybody: with a generation of codes that is none of their earlier stay (`firstGeneration`).
   */
  ensure(userId: string, now: number) {
    let user = this.users.get(userId);
    if (!user) {
      user = { generation: firstGeneration(), notify: true, started: false, createdAt: now };
      this.users.set(userId, user);
      this.scheduleSave();
    }
    return user;
  }

  /**
   * Changes what a person has set. (Their generation is not among it: whatever else is handed over
   * is left alone, so that a generation can only move on.)
   * @returns the person; null for somebody unknown
   */
  update(userId: string, changes: Partial<Settings>) {
    const user = this.users.get(userId);
    if (!user) return null;
    if (changes.notify !== undefined) user.notify = changes.notify;
    if (changes.started !== undefined) user.started = changes.started;
    this.scheduleSave();
    return user;
  }

  /**
   * A new code for a person: their generation moves on, and every code they were given before is
   * void from now on.
   * @returns the person; null for somebody unknown
   * @throws when there is no number to move on to (no count of replacements comes to that: only an
   *         entry written by hand stands at the last number there is). The entry stays as it was: a
   *         number beyond could be neither written into a code nor read from the file again.
   */
  nextGeneration(userId: string) {
    const user = this.users.get(userId);
    if (!user) return null;
    if (!isGeneration(user.generation + 1)) throw new Error(`${this.file}: у записи "${userId}" поколение кода — последнее из возможных чисел, заменить код нельзя`);
    user.generation += 1;
    this.scheduleSave();
    return user;
  }

  /**
   * The bot could not get through to a person at `since`. Remembered as the moment their silence
   * began, unless an earlier one is remembered already: a break is one, however many times it was met.
   * @returns the person; null for somebody unknown
   */
  silent(userId: string, since: number) {
    const user = this.users.get(userId);
    if (!user) return null;
    if (user.silentSince !== undefined && user.silentSince <= since) return user;
    user.silentSince = since;
    this.scheduleSave();
    return user;
  }

  /** The person has been told what they missed, or missed nothing: their silence is over. */
  heard(userId: string) {
    const user = this.users.get(userId);
    if (!user || user.silentSince === undefined) return;
    delete user.silentSince;
    this.scheduleSave();
  }

  /** Removes a person, whole: nothing of them is kept. (What becomes of the code they had: see `ensure`.) */
  remove(userId: string) {
    if (this.users.delete(userId)) this.scheduleSave();
  }

  scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.flush(), 300);
  }

  /** Writes the user list at once (also called on shutdown). The file is replaced, never half-written. */
  flush() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    const temporary = `${this.file}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(Object.fromEntries(this.users), null, 2), { mode: 0o600 });
    fs.renameSync(temporary, this.file);
  }
}

export { Store };
